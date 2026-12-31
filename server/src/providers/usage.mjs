export const numberOrNull = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;

export function codexResult(stdout) {
  let answer = '', usage;
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text || answer;
    if (event.type === 'turn.completed' && event.usage) usage = event.usage;
  }
  if (!answer.trim()) throw new Error('Codex 未返回可读取的最终答复。');
  return {text:answer.trim(),usage:{
    inputTokens:numberOrNull(usage?.input_tokens),outputTokens:numberOrNull(usage?.output_tokens),
    cachedTokens:numberOrNull(usage?.cached_input_tokens),reasoningTokens:numberOrNull(usage?.reasoning_output_tokens)
  }, usageSource:usage ? 'provider_reported' : 'unknown'};
}

export function rateHeaders(headers) {
  const rows = [];
  for (const prefix of ['x-ratelimit','anthropic-ratelimit']) {
    for (const group of ['requests','tokens','input-tokens','output-tokens']) {
      const field = key => headers.get(prefix === 'x-ratelimit' ? prefix+'-'+key+'-'+group : prefix+'-'+group+'-'+key);
      const numeric = key => { const val=field(key); return val && /^\d+(?:\.\d+)?$/.test(val) ? numberOrNull(Number(val)) : null; };
      const remaining=numeric('remaining'), limit=numeric('limit');
      if (remaining===null && limit===null) continue;
      rows.push({label:({requests:'请求速率',tokens:'Token 速率','input-tokens':'输入 Token 速率','output-tokens':'输出 Token 速率'})[group],
        remaining,limit,reset:field('reset')?.slice(0,64) || null});
    }
  }
  return rows;
}
