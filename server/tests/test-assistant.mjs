import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbenchServer} from '../src/index.mjs';
test('本机助手使用所选连接，媒体目录与文本模型分开，视频可续查',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'rw-assistant-'));
 let lastEffort;
 const remote=createServer(async(req,res)=>{
  if(req.url==="/v1/chat/completions"){let raw="";for await(const chunk of req)raw+=chunk;lastEffort=JSON.parse(raw).reasoning_effort}
  const routes={'/v1/models':{data:[{id:'chat-test',supported_reasoning_levels:['low','high']},{id:'image-test',supported_endpoints:['/images/generations']},{id:'video-test',supported_endpoints:['/videos']}]},'/v1/chat/completions':{choices:[{message:{content:'本机接口验收'}}]},'/v1/images/generations':{data:[{b64_json:Buffer.from('sample').toString('base64')}]},'/v1/videos':{id:'v1',status:'queued'},'/v1/videos/v1':{status:'completed'}};
  res.end(req.url==='/v1/videos/v1/content'?'sample video':JSON.stringify(routes[req.url]));
 });
 await new Promise(r=>remote.listen(0,'127.0.0.1',r));const app=createWorkbenchServer({port:0,dataDir:dir});
 try{
 const {port}=await app.start(), manager=app.providerManager,p=manager.addCompatible('本机验收','http://127.0.0.1:'+remote.address().port+'/v1');
 await manager.refreshModels(p.id,'sample');
 const post=async(route,payload)=>{const r=await fetch('http://127.0.0.1:'+port+'/api/'+route,{method:'POST',body:JSON.stringify({provider:p.id,prompt:'测试',...payload})});assert.equal(r.status,200);return r.json()};
 const first=await post('assistant',{model:'chat-test',reasoningEffort:'high'});assert.equal(lastEffort,'high');const second=await post('assistant',{model:'chat-test',prompt:'另一对话'});
 assert.notEqual(first.id,second.id);const resumed=await post('assistant',{model:'chat-test',session:first.id,prompt:'续问'});assert.equal(resumed.history.length,4);assert.equal(resumed.history[0],'用户：测试');assert.equal(second.history.length,2);
 const image=await post('media',{model:'image-test',kind:'image'});assert.equal(readFileSync(image.file,'utf8'),'sample');
 const {job}=await post('media',{model:'video-test',kind:'video'});const video=await post('media',{job});assert.equal(readFileSync(video.file,'utf8'),'sample video');
 }finally{await app.stop();await new Promise(r=>remote.close(r));rmSync(dir,{recursive:true,force:true})}
});
