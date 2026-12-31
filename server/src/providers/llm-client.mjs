import {effortParams} from './reasoning.mjs';
import { codexResult, rateHeaders, numberOrNull } from './usage.mjs';
import { providerCredential } from './catalog.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * 统一模型执行客户端。
 * 区分真实供应商返回、本地估算、未知（null，不得以 0 代替）以及离线测试执行器。
 */
export async function executeModelCall({
  provider,
  localKey,
  modelId,
  reasoningEffort,
  systemPrompt,
  userPrompt,
  stageKey,
  toolLabel,
  signal,
  workspacePath,
  timeoutMs = 180000
}) {
  const startedAt = Date.now();

  if (!provider) {
    throw new Error('未提供有效的模型供应商配置');
  }

  // 2. 本机 Codex CLI（ChatGPT Plus 订阅）
  if (provider.id === 'prov_codex_local_sub' || provider.channel_type === 'subscription') {
    const binPath = provider.quota?.binaryPath || 'codex';
    const login = await execFileAsync(binPath, ['login', 'status'], { timeout: 5000, signal })
      .catch(() => ({stdout:'', stderr:''}));
    if (!/logged in using chatgpt/i.test(login.stdout + ' ' + login.stderr)) {
      throw new Error('此连接需要 Codex 使用 ChatGPT 账户登录。请在终端运行 codex login，再刷新模型连接。');
    }
    const promptCombined = `${systemPrompt}\n\n---\n\n${userPrompt}`;
    const args = ['exec', '--json', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check', '-'];
    if (modelId && modelId !== 'codex-default') args.splice(1, 0, '-m', modelId);
    if (reasoningEffort) args.splice(1, 0, '-c', 'model_reasoning_effort=' + JSON.stringify(reasoningEffort));
    const call = execFileAsync(binPath, args, {
      cwd: workspacePath,
      signal,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024
    });
    call.child.stdin.on('error', () => {});
    call.child.stdin.end(promptCombined);
    const { stdout } = await call.catch(error => {
      const details = String(error.stderr || '');
      if (signal?.aborted) throw new Error('运行已停止。');
      if (/usage limit|quota exceeded|insufficient_quota/i.test(details)) {
        const reset = details.match(/try again at ([^\r\n.]+)/i)?.[1]?.trim();
        throw new Error('本机 Codex 订阅额度已用完。' + (reset ? '账户提示的重试时间为 ' + reset + '。' : '请在额度恢复后重试。'));
      }
      if (error.killed) throw new Error('模型在规定时间内未完成。可以缩小本步范围后重新发送。');
      const lastError = details.split('\n').filter(line => /^ERROR:/i.test(line)).at(-1)?.slice(6).trim();
      throw new Error(lastError ? 'Codex 未完成本次运行：' + lastError.slice(0, 480) : 'Codex 未完成本次运行，请检查登录状态和网络连接。');
    });
    const result = codexResult(stdout);
    return {
      ...result, summary:result.text.slice(0,220), evidenceItems:[], openIssues:[],
      costUsd:null,
      isDemo: false,
      durationMs: Date.now() - startedAt
    };
  }

  // 3. OpenAI / OpenAI-Compatible API
  if (provider.vendor !== 'Anthropic' && provider.channel_type === 'api_key') {
    const envName = provider.credential_ref?.startsWith('env:') ? provider.credential_ref.slice(4) : 'OPENAI_API_KEY';
    const apiKey = providerCredential(provider, localKey);
    if (!apiKey) {
      throw new Error(`缺少 API 密钥（环境变量 ${envName} 未设置）。如需使用本机订阅请显式切换供应商。`);
    }
    const url = `${provider.base_url.replace(/\/$/, '')}/chat/completions`;
    const body = {
      model: modelId || 'gpt-5',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
    if(reasoningEffort)Object.assign(body,effortParams(provider,reasoningEffort));

    const resp = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`${provider.name} 返回错误 (${resp.status}): ${errText.slice(0, 300)}`);
    }
    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content || '';
    const u = data.usage || {};
    return {
      text,
      summary: text.slice(0, 220),
      evidenceItems: [],
      openIssues: [],
      usage: {
        inputTokens: u.prompt_tokens ?? null,
        outputTokens: u.completion_tokens ?? null,
        cachedTokens: u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? null,
        reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? null
      },
      rateLimits:rateHeaders(resp.headers),
      costUsd: numberOrNull(u.cost_usd),
      usageSource: data.usage ? 'provider_reported' : 'unknown',
      isDemo: false,
      durationMs: Date.now() - startedAt
    };
  }

  // 4. Anthropic API
  if (provider.vendor === 'Anthropic') {
    const envName = provider.credential_ref?.startsWith('env:') ? provider.credential_ref.slice(4) : 'ANTHROPIC_API_KEY';
    const apiKey = providerCredential(provider, localKey);
    if (!apiKey) {
      throw new Error(`缺少 Anthropic API 密钥（环境变量 ${envName} 未设置）`);
    }
    const url = `${provider.base_url.replace(/\/$/, '')}/messages`;
    const resp = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: modelId || 'claude-sonnet-4-5',
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }]
      }),
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])])
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Anthropic API 返回错误 (${resp.status}): ${errText.slice(0, 300)}`);
    }
    const data = await resp.json();
    const text = (data.content || []).map((c) => c.text || '').join('\n');
    const u = data.usage || {};
    return {
      text,
      summary: text.slice(0, 220),
      evidenceItems: [],
      openIssues: [],
      usage: {
        inputTokens: u.input_tokens == null ? null : u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        outputTokens: u.output_tokens ?? null,
        cachedTokens: u.cache_read_input_tokens ?? null,
        reasoningTokens: null
      },
      rateLimits:rateHeaders(resp.headers),
      costUsd: numberOrNull(u.cost_usd),
      usageSource: data.usage ? 'provider_reported' : 'unknown',
      isDemo: false,
      durationMs: Date.now() - startedAt
    };
  }

  throw new Error(`暂不支持的供应商协议：${provider.vendor}`);
}

