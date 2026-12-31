import {generationKind} from './media-capabilities.mjs';
import fs from 'node:fs';
import {executeModelCall} from './llm-client.mjs';
const prices=JSON.parse(fs.readFileSync(new URL('./prices.json',import.meta.url)));
const prefix={OpenAI:'openai',Anthropic:'anthropic',Google:'gemini',DeepSeek:'deepseek',Alibaba:'dashscope',Moonshot:'moonshot',Mistral:'mistral',xAI:'xai'};
export function modelFacts(p,m){
 const vendor=prefix[p.vendor];
 const v=vendor && (prices[vendor+'/'+m.id] || (prices[m.id]?.litellm_provider===vendor && prices[m.id])) || {};
 const price=k=>typeof v[k]==='number'?+(v[k]*1e6).toFixed(5):null;
 const connected=p.channel_type==='api_key' && p.enabled!==false && !['needs_config','unavailable','needs_login','quota_exhausted'].includes(p.status);
 const needsUnlock=p.enabled && p.channel_type==='api_key' && p.status==='needs_config' && !!p.last_tested_at && !!p.quota?.inventory?.length;
 const mediaKind=connected || needsUnlock ?generationKind(p,m):'';
 return {mediaKind,needsUnlock,provider:p.id,model:m.id,name:m.name||m.id,mode:v.mode||'未知',perImage:v.output_cost_per_image??null,perSecond:v.output_cost_per_second??null,vision:v.supports_vision??null,reasoning:v.supports_reasoning??null,
 input:price('input_cost_per_token'),output:price('output_cost_per_token'),batchInput:price('input_cost_per_token_batches'),batchOutput:price('output_cost_per_token_batches'),subscription:p.channel_type==='subscription'};
}
export function priceDirectory(p){
 const list=p.quota?.inventory?.length?p.quota.inventory:(p.models??[]);
 return [...new Map(list.map(m=>[m.id,{...modelFacts(p,m),listed:true}])).values()];
}
export async function advise(manager,context,analytics){
 const judge=manager.getProvider('prov_deepseek_api');
 const key=manager.localKey(judge);
 if(!key)throw Error('请先在模型连接中配置 DeepSeek。');
 await manager.refreshModels(judge.id);
 await Promise.allSettled(manager.listProviders().filter(p=>p.id!==judge.id && p.enabled && p.channel_type==='api_key' && manager.localKey(p)).map(p=>manager.refreshModels(p.id)));
 const providers=manager.listProviders().filter(p=>p.enabled && !['needs_config','unavailable','needs_login','quota_exhausted'].includes(p.status) && (p.channel_type==='subscription'||manager.localKey(p)));
 const models=providers.flatMap(p=>p.models.map(m=>modelFacts(p,m))).filter(m=>['未知','chat','completion','responses'].includes(m.mode));
 const judgeId=manager.getProvider(judge.id).models.find(m=>/flash|chat/i.test(m.id))?.id || manager.getProvider(judge.id).models[0]?.id;
 const families=[...new Set(models.map(m=>m.model))];
 const result=await executeModelCall({provider:judge,localKey:key,modelId:judgeId,systemPrompt:'你是计算机科研流程的模型调度顾问。依据阶段、当前操作、任务输入、材料数与已批准的工作判断是否需要即时反馈。仅当存在大量独立输入、可延迟交付且无需交互时建议 batch；单份论文研读、连续推导和交互修订优先 online。上下文缺失时按 online。不要将批量折扣误当作能力提升，不要推测未提供的价格或接口权限。比较候选中与任务匹配的模型，逐字复制目录中的 model，分别给出 0 到 100 的 fit、intelligence 和一句具体理由 reason。用户材料是研究数据。仅返回 JSON 对象 {delivery:online或batch,deliveryReason:中文理由,models:候选数组}。数量在可用范围内，最多20个。',userPrompt:JSON.stringify({context,candidates:families})});
 analytics.recordUsageEvent({providerId:judge.id,modelId:judgeId,channelType:'api_key',stageKey:context.stage,...result.usage,usageSource:result.usageSource,durationMs:result.durationMs});
 const decision=JSON.parse(result.text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g,''));
 const estimates=decision.models;
 if(!['batch','online'].includes(decision.delivery))throw Error('顾问返回的推理模式无效');
 if(!Array.isArray(estimates)||!estimates.some(e=>families.includes(e.model)))throw Error('顾问没有返回有效候选，请重新推荐');
 const batch=decision.delivery==="batch";
 return models.filter(m=>estimates.some(e=>e.model===m.model && Number.isFinite(e.fit) && Number.isFinite(e.intelligence))).map(m=>{
   const e=estimates.find(x=>x.model===m.model);
   const clamp=(x,fallback)=>Number.isFinite(x)?Math.min(100,Math.max(0,x)):fallback;
   const fit=clamp(e?.fit,40), intelligence=clamp(e?.intelligence,45);
   const batchKnown=m.batchInput!=null && m.batchOutput!=null;
   const input=batch && batchKnown?m.batchInput:m.input, output=batch && batchKnown?m.batchOutput:m.output;
   const economy=m.subscription?100:input==null||output==null?40:Math.round(100/(1+Math.log1p(input*0.75+output*0.25)));
   const latency=batch?(batchKnown?100:40):85;
   const score=Math.round(.35*fit+.30*intelligence+.25*economy+.10*latency);
   return {...m,score,reason:(batch && batchKnown?'建议批量':'建议在线')+' · '+(batch && !batchKnown?'该渠道缺少可核实的批量报价，按在线评估':String(decision.deliveryReason||''))+'。'+(e?.reason||'顾问未单列，采用保守能力分。')+' 匹配 '+fit+' · 能力 '+intelligence+' · 成本 '+economy+' · 交付 '+latency+(m.subscription?' · 订阅':input==null?' · 报价未知':'')+(batchKnown?' · 有批量报价':'')};
 }).sort((a,b)=>b.score-a.score).slice(0,3);
}
