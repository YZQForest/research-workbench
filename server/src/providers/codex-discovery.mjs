import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COMMON_CODEX_PATHS = [
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
  path.join(os.homedir(), '.local/bin/codex'),
  path.join(os.homedir(), '.npm-global/bin/codex'),
  '/Applications/Codex.app/Contents/Resources/bin/codex'
];

export function findCodexBinary() {
  try {
    const p = execFileSync('which', ['codex'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (p && fs.existsSync(p)) return p;
  } catch {
    // fallback to common locations
  }
  for (const candidate of COMMON_CODEX_PATHS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readModels(binaryPath) {
  const fallback = [{ id: 'codex-default', name: '跟随 Codex 本机设置' }];
  try {
    const json = execFileSync(binaryPath, ['debug','models'], {encoding:'utf8', timeout:6500, maxBuffer:8*1024*1024, stdio:['ignore','pipe','ignore']});
    const {models} = JSON.parse(json);
    const choices = models.filter(m => m.visibility === 'list' && typeof m.slug === 'string').map(m => ({
      id:m.slug, name:m.display_name || m.slug,
      efforts:(m.supported_reasoning_levels || []).map(r => r.effort).filter(Boolean)
    }));
    return [...choices, ...fallback];
  } catch { return fallback; }
}

/**
 * 优先发现本机已登录的 Codex CLI / 客户端。
 * 严格遵循官方认证命令 `codex login status`，绝不读取浏览器 Cookie 或提取第三方 Token，
 * 且标记 host_scope = 'mac_only'，禁止复制到远端服务器。
 */
export function discoverLocalCodex() {
  const binaryPath = findCodexBinary();
  const appInstalled = fs.existsSync('/Applications/Codex.app');

  if (!binaryPath) {
    return {
      found: false,
      appInstalled,
      binaryPath: null,
      version: null,
      authenticated: false,
      authMethod: 'none',
      plan: null,
      needsLogin: true,
      loginCommand: 'codex login',
      hostScope: 'mac_only',
      note: appInstalled
        ? '已检测到 Codex.app，但未在 PATH 中发现 codex CLI，请在设置中关联或安装 CLI 后重试。'
        : '本机未检测到 codex CLI。如需使用现有 ChatGPT 订阅，请先在本机安装并登录 Codex（不会复制凭据到服务器）。'
    };
  }

  let version = 'unknown';
  try {
    version = execFileSync(binaryPath, ['--version'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    // ignore
  }

  let statusOutput = '';
  let authenticated = false;
  let authMethod = 'none';
  try {
    const login = spawnSync(binaryPath, ['login', 'status'], { encoding: 'utf8', timeout: 5000 });
    statusOutput = [login.stdout, login.stderr].filter(Boolean).join(' ').trim();
    authenticated = login.status === 0 && /logged in using chatgpt/i.test(statusOutput);
    authMethod = authenticated ? 'chatgpt_subscription' : /api key/i.test(statusOutput) ? 'api_key' : 'none';
  } catch (err) {
    statusOutput = (err.stdout || err.stderr || '').toString().trim();
    authenticated = false;
  }

  return {
    found: true,
    appInstalled,
    binaryPath,
    version,
    authenticated,
    authMethod,
    statusOutput: authenticated ? '已通过 ChatGPT 账户登录' : authMethod === 'api_key' ? '当前使用 API 密钥登录' : '尚未登录',
    plan: authMethod === 'chatgpt_subscription' ? 'ChatGPT 账户（本机 Codex）' : null,
    models: authenticated ? readModels(binaryPath) : [],
    needsLogin: !authenticated,
    loginCommand: 'codex login',
    hostScope: 'mac_only',
    note: authenticated
      ? '已自动发现本机有效 Codex 登录，选中即可直接执行任务；该订阅仅限本机使用，不会同步到远程服务器。'
      : '已找到 codex CLI，但当前未登录或授权已过期，请在终端执行 `codex login` 完成授权。'
  };
}
