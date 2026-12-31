import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkbenchDB} from '../src/db.mjs';
import {AnalyticsAndProfile} from '../src/analytics/profile.mjs';
import {readLedger} from '../src/analytics/ledger.mjs';
import {balanceMeters,codexMeters,AccountQuotas} from '../src/analytics/quota.mjs';
import {executeModelCall} from '../src/providers/llm-client.mjs';
import {rateHeaders,codexResult} from '../src/providers/usage.mjs';

test('模型账本保留未知与零，按本地日界线筛选、去重并分页', t=>{
  const db=new WorkbenchDB(':memory:');t.after(()=>db.close());
  const analytics=new AnalyticsAndProfile(db);
  const now=Date.parse('2026-11-30T16:05:00Z'), stamp=new Date(now-60000).toISOString();
  const write=(id,fields={})=>analytics.recordUsageEvent({runId:id,providerId:'A',modelId:'alpha',projectId:'project1',createdAt:stamp,...fields});
  write('1',{inputTokens:8,outputTokens:2,cachedTokens:5,reasoningTokens:1,costUsd:0,durationMs:20});
  assert.equal(write('1').deduplicated,true);
  write('2',{inputTokens:0});
  write('3',{providerId:'B',modelId:'beta',createdAt:'2026-11-29T16:00:00.000Z'});
  write('approval',{eventKind:'approval'});
  write('demo',{isDemo:true,inputTokens:900});
  write('old',{createdAt:'2026-11-24T15:59:59.999Z'});
  const scoped=readLedger(db.db,{days:7},now);
  assert.equal(scoped.summary.calls,3);assert.equal(scoped.summary.tokens,10);assert.equal(scoped.summary.incomplete,2);
  assert.equal(scoped.summary.cost,0);assert.equal(scoped.summary.priced,1);assert.equal(scoped.projectCount,1);
  assert.equal(scoped.streak,2);assert.deepEqual(scoped.activity.map(x=>[x.day,x.calls,x.actions]),[['2026-11-30',1,0],['2026-12-01',2,1]]);
  const unknown=readLedger(db.db,{days:7,provider:'B',model:'beta'},now);
  assert.equal(unknown.summary.tokens,null);assert.equal(unknown.summary.cost,null);
  for(let i=0;i<21;i++)write('extra'+i);
  const second=readLedger(db.db,{days:7,provider:'A',page:999},now);
  assert.equal(second.page,2);assert.equal(second.calls.length,3);
  const shared=analytics.setShareState({enabled:true,fields:['nickname','cost','calls','rateLimits']});
  assert.deepEqual(Object.keys(analytics.getPublicSharedView(shared.share_token)).sort(),['nickname','privacyGuarantee','shared']);
});

test('账户窗口、余额和历史速率只使用已报告的值',async t=>{
  const w=codexMeters({rateLimitsByLimitId:{codex:{planType:'plus',primary:{usedPercent:100,windowDurationMins:300,resetsAt:1800000000},secondary:{usedPercent:0,windowDurationMins:10080},credits:{balance:'0'}}}});
  assert.deepEqual(w.lines.map(v=>v.value),['剩余 0%','剩余 100%','0']);assert.ok(w.lines[0].resetsAt);assert.equal(w.lines[1].resetsAt,null);
  assert.deepEqual(balanceMeters('prov_deepseek_api',{balance_infos:[{currency:'CNY',total_balance:'0',granted_balance:'0'}]})[0],{label:'CNY 账户余额',value:'0',detail:'赠送余额 0'});
  assert.deepEqual(balanceMeters('prov_moonshot_api',{data:{available_balance:0,cash_balance:1,voucher_balance:2}})[0].value,'0');
  const rows=rateHeaders(new Headers({'x-ratelimit-remaining-requests':'0','x-ratelimit-limit-requests':'100','anthropic-ratelimit-input-tokens-remaining':'7','Authorization':'secret'}));
  assert.equal(rows.length,2);assert.equal(rows[0].remaining,0);assert.equal(rows[1].limit,null);assert.equal(JSON.stringify(rows).includes('secret'),false);
  const db=new WorkbenchDB(':memory:');t.after(()=>db.close());
  db.db.prepare('INSERT INTO model_rate_headers VALUES (?,?,?,?)').run('A','alpha','2026-11-30T16:00:00Z',JSON.stringify(rows));
  const quotas=new AccountQuotas(db,{listProviders:()=>[{id:'A',name:'服务',enabled:true,status:'ready'}]});
  const [account]=(await quotas.read()).accounts;assert.equal(account.observedAt,null);assert.equal(account.lines[0].value,'0 / 100');assert.ok(account.lines[0].observedAt);
});

test('Codex 模型执行读取最终正文与真实事件中的 Token 字段',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'rwb-codex-usage-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const bin=join(directory,'codex');
  const events=[{type:'item.completed',item:{type:'reasoning',text:'private'}},{type:'item.completed',item:{type:'agent_message',text:'最终输出'}},{type:'turn.completed',usage:{input_tokens:900,output_tokens:20,cached_input_tokens:400}}].map(x=>JSON.stringify(x)).join('\n');
  writeFileSync(bin,`#!/bin/sh
if [ "$1" = login ]; then echo 'Logged in using ChatGPT'; exit 0; fi
case " $* " in *" --json "*) ;; *) exit 1 ;; esac
cat >/dev/null
cat <<'EVENTS'
${events}
EVENTS
`,{mode:0o700});
  const result=await executeModelCall({provider:{id:'prov_codex_local_sub',quota:{binaryPath:bin}},modelId:'example',userPrompt:'test',systemPrompt:'test',workspacePath:directory});
  assert.equal(result.text,'最终输出');assert.deepEqual(result.usage,{inputTokens:900,outputTokens:20,cachedTokens:400,reasoningTokens:null});assert.equal(result.costUsd,null);
  assert.equal(codexResult('{"type":"item.completed","item":{"type":"agent_message","text":"回答"}}').usageSource,'unknown');
});

test('研究阶段通过兼容 API 运行后，即使本地验收失败仍保留实际用量与限额',async t=>{
  const {createServer}=await import('node:http');
  const {createWorkbenchServer}=await import('../src/index.mjs');
  const endpoint=createServer((req,res)=>{
    const models=req.url==='/v1/models';
    res.writeHead(200,{'content-type':'application/json','x-ratelimit-remaining-requests':'12','x-ratelimit-limit-requests':'24'});
    res.end(JSON.stringify(models?{data:[{id:'research-local'}]}:{choices:[{message:{content:'短'}}],usage:{prompt_tokens:30,completion_tokens:2,prompt_tokens_details:{cached_tokens:10},cost_usd:0.01}}));
  });
  await new Promise(resolve=>endpoint.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>endpoint.close(resolve)));
  const dir=mkdtempSync(join(tmpdir(),'rwb-profile-integration-'));
  const app=createWorkbenchServer({dataDir:dir,port:0});const {port}=await app.start();
  t.after(async()=>{await app.stop();rmSync(dir,{recursive:true,force:true});});
  const provider=app.providerManager.addCompatible('验收接口','http://127.0.0.1:'+endpoint.address().port+'/v1');
  await app.providerManager.refreshModels(provider.id,'local-fixture');
  const {project}=app.agentEngine.createProject({title:'实验课题',direction:'计算机'});
  const result=await app.agentEngine.runStage({projectId:project.id,stageKey:'05_experiment',providerId:provider.id,modelId:'research-local',tools:['model']});
  assert.equal(result.ok,false);
  const endpointURL='http://127.0.0.1:'+port+'/api/analytics/';
  const ledger=await (await fetch(endpointURL+'model-usage')).json();
  assert.equal(ledger.summary.calls,1);assert.equal(ledger.summary.tokens,32);assert.equal(ledger.calls[0].status,'failed');assert.equal(ledger.calls[0].project,'实验课题');
  // Keep this acceptance fixture independent of all real credentials.
  app.db.db.prepare('UPDATE providers SET enabled=0 WHERE id!=?').run(provider.id);
  const quotas=await (await fetch(endpointURL+'account-quotas')).json();
  assert.equal(quotas.accounts[0].lines[0].value,'12 / 24');
});
