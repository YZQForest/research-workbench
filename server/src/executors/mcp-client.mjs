import { spawn } from 'node:child_process';
import readline from 'node:readline';

/**
 * 真实 MCP (Model Context Protocol) 客户端实现：
 * 支持 stdio 与 Streamable HTTP 两种官方标准传输方式。
 * 完整支持：initialize 协议握手 -> notifications/initialized -> tools/list -> tools/call。
 */

export async function callMcpStdio({ command, args = [], env = {}, action = 'discover', toolName = '', toolArgs = {}, timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();
    let nextId = 1;
    let stderrBuf = '';

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`MCP stdio 请求超时 (${timeoutMs}ms): ${stderrBuf.slice(0, 200)}`));
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 MCP stdio 进程: ${err.message}`));
    });

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const { res, rej } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        }
      } catch {
        // 忽略非 JSON 日志行
      }
    });

    const sendRequest = (method, params = {}) => new Promise((res, rej) => {
      const id = nextId++;
      pending.set(id, { res, rej });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const sendNotification = (method, params = {}) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    };

    (async () => {
      try {
        const initResult = await sendRequest('initialize', {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {}, resources: {}, prompts: {} },
          clientInfo: { name: 'research-agent-workbench', version: '1.0.0' }
        });
        sendNotification('notifications/initialized', {});

        const toolsRes = await sendRequest('tools/list', {});
        const tools = toolsRes?.tools || [];

        let resources = [];
        if (initResult?.capabilities?.resources) {
          try {
            const r = await sendRequest('resources/list', {});
            resources = r?.resources || [];
          } catch {
            // optional
          }
        }

        let prompts = [];
        if (initResult?.capabilities?.prompts) {
          try {
            const p = await sendRequest('prompts/list', {});
            prompts = p?.prompts || [];
          } catch {
            // optional
          }
        }

        let callResult = null;
        if (action === 'call' && toolName) {
          callResult = await sendRequest('tools/call', {
            name: toolName,
            arguments: toolArgs
          });
        }

        clearTimeout(timer);
        child.kill('SIGTERM');
        resolve({
          transport: 'stdio',
          serverInfo: initResult?.serverInfo || {},
          capabilities: initResult?.capabilities || {},
          tools,
          resources,
          prompts,
          callResult
        });
      } catch (err) {
        clearTimeout(timer);
        child.kill('SIGTERM');
        reject(err);
      }
    })();
  });
}

export async function callMcpStreamableHttp({ url, headers = {}, action = 'discover', toolName = '', toolArgs = {}, timeoutMs = 10000, fetchImpl = fetch }) {
  let sessionId = null;

  async function rpc(method, params = {}, isNotification = false) {
    const reqHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers
    };
    if (sessionId) reqHeaders['Mcp-Session-Id'] = sessionId;

    const payload = isNotification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id: Math.floor(Math.random() * 1e6), method, params };

    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });

    const newSid = resp.headers.get('mcp-session-id');
    if (newSid) sessionId = newSid;

    if (isNotification) return null;
    if (!resp.ok) {
      throw new Error(`MCP Streamable HTTP 返回错误 (${resp.status}): ${(await resp.text()).slice(0, 200)}`);
    }

    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('text/event-stream')) {
      const raw = await resp.text();
      const dataLines = raw.split('\n').filter((l) => l.startsWith('data:'));
      for (let i = dataLines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(dataLines[i].slice(5).trim());
          if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error));
          if (parsed.result !== undefined) return parsed.result;
        } catch {
          // continue
        }
      }
      throw new Error('SSE 响应中未找到有效 JSON-RPC 结果');
    }

    const parsed = await resp.json();
    if (parsed.error) throw new Error(parsed.error.message || JSON.stringify(parsed.error));
    return parsed.result;
  }

  const initResult = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: { tools: {}, resources: {}, prompts: {} },
    clientInfo: { name: 'research-agent-workbench', version: '1.0.0' }
  });
  await rpc('notifications/initialized', {}, true);

  const toolsRes = await rpc('tools/list', {});
  const tools = toolsRes?.tools || [];

  let callResult = null;
  if (action === 'call' && toolName) {
    callResult = await rpc('tools/call', { name: toolName, arguments: toolArgs });
  }

  return {
    transport: 'streamable_http',
    sessionId,
    serverInfo: initResult?.serverInfo || {},
    capabilities: initResult?.capabilities || {},
    tools,
    callResult
  };
}
