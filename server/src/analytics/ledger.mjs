const DAY=86400000, offset=8*3600000;

export function readLedger(db,query={},now=Date.now()) {
  const days=[7,30,90,365].includes(Number(query.days))?Number(query.days):30;
  const today=Math.floor((now+offset)/DAY)*DAY-offset;
  const from=new Date(today-(days-1)*DAY).toISOString(), to=new Date(now).toISOString();
  const conditions=['e.is_demo=0','e.created_at>=?','e.created_at<=?'];
  const args=[from,to];
  const modelOnly="e.event_kind='model_run'";
  const baseWhere=conditions.join(' AND ');
  const providers=db.prepare(`SELECT DISTINCT e.provider_id id, COALESCE(p.name,NULLIF(e.provider_id,''),'未知供应商') name FROM usage_events e LEFT JOIN providers p ON p.id=e.provider_id WHERE ${baseWhere} AND ${modelOnly} ORDER BY name`).all(...args);
  if(query.provider) {conditions.push('e.provider_id=?');args.push(query.provider);}
  const models=db.prepare(`SELECT DISTINCT e.model_id id FROM usage_events e WHERE ${conditions.join(' AND ')} AND ${modelOnly} ORDER BY id`).all(...args);
  if(query.model) {conditions.push('e.model_id=?');args.push(query.model);}
  const where=conditions.join(' AND ');
  const fields=`COUNT(*) calls,COUNT(DISTINCT NULLIF(e.project_id,'')) projects,SUM(input_tokens) input,SUM(output_tokens) output,SUM(cached_tokens) cached,
    SUM(reasoning_tokens) reasoning,SUM(cost_usd) cost,COUNT(cost_usd) priced,
    COUNT(CASE WHEN input_tokens IS NULL OR output_tokens IS NULL THEN 1 END) incomplete,
    SUM(CASE WHEN input_tokens IS NOT NULL OR output_tokens IS NOT NULL THEN COALESCE(input_tokens,0)+COALESCE(output_tokens,0) END) tokens,
    AVG(NULLIF(duration_ms,0)) meanMs`;
  const summary=db.prepare(`SELECT ${fields} FROM usage_events e WHERE ${where} AND ${modelOnly}`).get(...args);
  const groups=db.prepare(`SELECT COALESCE(p.name,e.provider_id) provider,e.model_id model,e.channel_type channel,${fields}
    FROM usage_events e LEFT JOIN providers p ON p.id=e.provider_id WHERE ${where} AND ${modelOnly}
    GROUP BY e.provider_id,e.model_id,e.channel_type ORDER BY calls DESC,model`).all(...args);
  const activity=db.prepare(`SELECT date(created_at,'+8 hours') day,COUNT(CASE WHEN ${modelOnly} THEN 1 END) calls,
    COUNT(CASE WHEN e.event_kind!='model_run' THEN 1 END) actions FROM usage_events e WHERE ${where} GROUP BY day ORDER BY day`).all(...args);
  const recentDay = new Date(today+offset).toISOString().slice(0,10);
  let streak=0, dayKey=Date.parse(recentDay);
  const active=new Set(activity.map(x=>x.day));
  if(!active.has(recentDay)) dayKey-=DAY;
  while(active.has(new Date(dayKey).toISOString().slice(0,10))){streak++;dayKey-=DAY;}
  const pageSize=20, pages=Math.max(1,Math.ceil(summary.calls/pageSize));
  const page=Math.min(pages,Math.max(1,Math.trunc(Number(query.page))||1));
  const calls=db.prepare(`SELECT e.id,e.run_id,e.created_at time,e.model_id model,e.channel_type channel,
    COALESCE(p.name,e.provider_id) provider,pr.title project,e.stage_key stage,e.reasoning_effort effort,e.duration_ms ms,
    e.input_tokens input,e.output_tokens output,e.cached_tokens cached,e.reasoning_tokens reasoning,e.cost_usd cost,
    e.usage_source source,r.status FROM usage_events e LEFT JOIN providers p ON p.id=e.provider_id
    LEFT JOIN projects pr ON pr.id=e.project_id LEFT JOIN runs r ON r.id=e.run_id WHERE ${where} AND ${modelOnly}
    ORDER BY e.created_at DESC,e.id DESC LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize);
  return {days,from,to,page,pages,pageSize,summary,activity,streak,groups,calls,providers,models,
    projectCount:summary.projects};
}
