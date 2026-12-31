import test from 'node:test';
import assert from 'node:assert/strict';
import {advise} from '../src/providers/advisor.mjs';
import {catalog} from '../src/providers/catalog.mjs';

test('顾问根据任务决定推理方式，候选逐渠道计价并限制为前三',async t=>{
  const preset=catalog.find(p=>p.id==='prov_deepseek_api');
  const judge={...preset,base_url:preset.base,credential_ref:'env:'+preset.env,channel_type:'api_key',enabled:true,status:'ready',models:[{id:'deepseek-chat'}]};
  const models=['gpt-4o','gpt-4o-mini','gpt-4.1','gpt-4.1-mini'];
  const provider={id:'prov_openai_api',vendor:'OpenAI',channel_type:'api_key',enabled:true,status:'ready',models:models.map(id=>({id}))};
  const manager={getProvider:()=>judge,listProviders:()=>[judge,provider],refreshModels:async()=>{},localKey:()=>'test'};
  let delivery='batch';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,preset.base+'/chat/completions');
    const [system,input]=JSON.parse(opts.body).messages;assert.match(system.content,/在线|即时/);
    assert.equal(JSON.parse(input.content).context.action,'逐条评价');
    const answer={delivery,deliveryReason:'按任务交付约束判断',models:models.map((model,i)=>({model,fit:90-i,intelligence:85,reason:'适合此任务'}))};
    return Response.json({choices:[{message:{content:JSON.stringify(answer)}}]});
  });
  for(delivery of ['batch','online']){
    const rows=await advise(manager,{action:'逐条评价'},{recordUsageEvent(){}});
    assert.equal(rows.length,3);assert.ok(rows.every(r=>Number.isFinite(r.score)));
    assert.ok(rows[0].score>=rows[1].score && rows[1].score>=rows[2].score);
    assert.ok(rows.every(r=>r.reason.startsWith(delivery==='batch' && r.batchInput!=null && r.batchOutput!=null?'建议批量':'建议在线')));
  }
});
