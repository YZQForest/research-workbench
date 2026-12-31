import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbenchServer} from '../src/index.mjs';
import {priceDirectory} from '../src/providers/advisor.mjs';
test('常用模型按渠道独立保存，重启保留，可分别取消',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'wb-favorites-'));
 let app=createWorkbenchServer({dataDir:dir,port:0});
 try{
 let {port}=await app.start();
 const request=async(body)=>await(await fetch('http://127.0.0.1:'+port+'/api/model-favorites',body?{method:'PUT',body:JSON.stringify(body)}:{})).json();
 const ids=['prov_deepseek_api','prov_openai_api'];
 for(const provider of ids){
  app.providerManager.updateProvider(provider,{models:[{id:'same',name:'渠道原名'}]});
  assert.equal(priceDirectory(app.providerManager.getProvider(provider))[0].name,'渠道原名');
  await request({provider,model:'same',selected:true});
 }
 await app.stop();app=createWorkbenchServer({dataDir:dir,port:0});({port}=await app.start());
 assert.equal((await request()).ids.length,2);
 assert.deepEqual((await request({provider:ids[0],model:'same',selected:false})).ids,[ids[1]+'/same']);
 }finally{await app.stop();rmSync(dir,{recursive:true,force:true})}
});
