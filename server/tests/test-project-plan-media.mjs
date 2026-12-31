import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbenchServer} from './workbench-fixture.mjs';
import {analyzePlan,readPlan} from '../src/workflow/project-plan.mjs';
import {generationKind} from '../src/providers/media-capabilities.mjs';
import {mediaRequest} from '../src/providers/media.mjs';

test('课题计划读取目标与材料，持久化模型提出的具体行动，并识别新增证据',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'rw-plan-')),app=createWorkbenchServer({port:0,dataDir:dir});
 try {
  await app.start();const e=app.agentEngine;
  const {project}=e.createProject({title:'缓存尾延迟',direction:'比较固定容量下两种缓存策略的 P99'});
  const state=e.getProject(project.id);
  e.modelCall=async({userPrompt})=>{
    const ctx=JSON.parse(userPrompt);assert.match(ctx.direction,/P99/);
    return {text:JSON.stringify({assessment:'缺少访问轨迹',steps:[{stage:'05_experiment',title:'重放同一条访问轨迹',deliverable:'输出两种策略的 P99 差值'}]})};
  };
  const testEngine={...e,providerManager:{listProviders:()=>[{id:"local-test",enabled:true,models:[{id:"plan-test"}]}],localKey:()=>null}};
  await analyzePlan(testEngine,state,"local-test","plan-test");
  assert.equal(readPlan(e.db.db,state).stale,false);
  const changed={...state,materials:[{name:'trace.csv'}]};
  assert.equal(readPlan(e.db.db,changed).stale,true);
  assert.match(readPlan(e.db.db,changed).steps[0].title,/轨迹/);
 }finally{await app.stop();rmSync(dir,{recursive:true,force:true})}
});

test('按渠道选择实际生成接口，视觉理解模型不进入视频菜单',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'rw-channels-'));
 let last,body;
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
   last=String(url);body=JSON.parse(opts.body);
   return Response.json(last.endsWith('/video/submit')?{requestId:'v'}:last.endsWith('/tasks')?{id:'v'}:last.includes('multimodal-generation')?{output:{choices:[{message:{content:[{image:'data:image/png;base64,YQ=='}]}}]}}:{data:[{b64_json:'YQ=='}]});
 });
 try{
  for(const [base,id,kind,route] of [
   ['https://api.siliconflow.cn/v1','MiniMaxAI/MiniMax-H3','video','/video/submit'],
   ['https://ark.cn-beijing.volces.com/api/v3','doubao-seedance-2-0-260128','video','/contents/generations/tasks'],
   ['https://ark.cn-beijing.volces.com/api/v3','doubao-seedream-5-0-260128','image','/images/generations'],
   ['https://dashscope.aliyuncs.com/compatible-mode/v1','qwen-image-3.0','image','/api/v1/services/aigc/multimodal-generation/generation'],
   ['https://openrouter.ai/api/v1','test-image','image','/images']
  ]){
   const m={id,outputs:[kind],dedicated:true};
   const p={id:'channel',enabled:true,base_url:base,models:[m]};
   assert.equal(generationKind(p,m),kind);assert.equal(generationKind(p,{id:'visual-qa-v1'}),'');
   const result=await mediaRequest({listProviders:()=>[p],localKey:()=>'test'},{prepare:()=>({run(){}})},dir,{provider:'channel',model:id,prompt:'prompt',kind});
   assert.ok(last.endsWith(route));assert.equal(body.model,id);assert.ok(result.job||result.file);
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
});
