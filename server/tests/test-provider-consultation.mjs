import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createWorkbenchServer } from '../src/index.mjs';
import { catalog, providerCredential, discoverModels } from '../src/providers/catalog.mjs';
import { executeModelCall } from '../src/providers/llm-client.mjs';
import { WORKFLOW_STAGES } from '../src/workflow/stages.mjs';

test('八家供应商各用自己的凭据和模型目录', async () => {
  assert.equal(catalog.length,8);
  for (const entry of catalog) {
    const provider = {...entry,base_url:entry.base,credential_ref:'env:' + entry.env};
    assert.equal(providerCredential(provider,'test-only'),'test-only');
    assert.equal(providerCredential({...provider,base_url:'https://invalid.example'},'test-only'),undefined);
    const models = await discoverModels(provider,'test-only',async (url,options) => {
      assert.equal(url.origin + url.pathname,entry.base + '/models');
      assert.equal(options.redirect,'error');
      assert.equal(entry.vendor === 'Anthropic' ? options.headers['x-api-key'] : options.headers.Authorization,entry.vendor === 'Anthropic' ? 'test-only' : 'Bearer test-only');
      return Response.json({data:[{id:'gpt-example'},{id:'text-embedding-3-large'}]});
    });
    assert.deepEqual(models,[{id:'gpt-example',name:'gpt-example'}]);
  }
});

test('自定义接口通过模型发现和执行，重启后保留，旧数据库补齐内置连接', async () => {
  const dir = mkdtempSync(join(tmpdir(),'provider-upgrade-'));
  const fake = createServer(async (req,res) => {
    assert.equal(req.headers.authorization,'Bearer local-fixture');
    res.setHeader('content-type','application/json');
    if(req.url === '/v1/models') return res.end(JSON.stringify({data:[{id:'research-text'}]}));
    assert.equal(req.url,'/v1/chat/completions');
    let raw=''; for await (const chunk of req) raw += chunk;
    assert.equal(JSON.parse(raw).model,'research-text');
    res.end(JSON.stringify({choices:[{message:{content:'fixture result'}}]}));
  });
  await new Promise(r=>fake.listen(0,'127.0.0.1',r));
  let app = createWorkbenchServer({dataDir:dir,port:0});
  try {
    await app.start();
    const manager = app.providerManager;
    const profile = manager.addCompatible('本机验证','http://127.0.0.1:' + fake.address().port + '/v1');
    assert.equal(await manager.refreshModels(profile.id,'local-fixture'),1);
    assert.equal(manager.listProviders().find(p=>p.id === profile.id).status,'ready');
    const result = await executeModelCall({provider:profile,localKey:manager.localKey(profile),modelId:'research-text',systemPrompt:'研究',userPrompt:'验证'});
    assert.equal(result.text,'fixture result');
    app.db.db.prepare('DELETE FROM providers WHERE id=?').run('prov_gemini_api');
    await app.stop(); app = createWorkbenchServer({dataDir:dir,port:0}); await app.start();
    assert.equal(app.providerManager.getProvider(profile.id).models[0].id,'research-text');
    assert.ok(app.providerManager.getProvider('prov_gemini_api'));
    assert.equal(app.providerManager.listProviders().find(p=>p.id===profile.id).status,'needs_config');
  } finally { await app.stop(); await new Promise(r=>fake.close(r)); rmSync(dir,{recursive:true,force:true}); }
});

test('九阶段可独立咨询，草稿和回读按课题与阶段存放', async () => {
  const dir=mkdtempSync(join(tmpdir(),'consult-stage-')), app=createWorkbenchServer({dataDir:dir,port:0});
  try {
    await app.start();
    const {project}=app.agentEngine.createProject({title:'阶段校验',direction:'计算机'});
    const intents=new Set();
    for(const stage of WORKFLOW_STAGES) {
      const record=app.externalAI.draftPrompt({project,stageKey:stage.key,stageName:stage.name,userQuestion:stage.desk.question,selectedFiles:[{content:'允许带出的两句话。',label:'原文'}]});
      intents.add(record.intent);
      assert.ok(record.prompt_text.includes(stage.desk.question));
      assert.equal(record.candidate_id,'');
      app.externalAI.recordResponse(record.id,{responseText:'独立意见',adoptedItems:['采纳项'],workspacePath:project.workspace_path});
      assert.equal(app.externalAI.listSessions(project.id,stage.key).length,1);
      assert.ok(readFileSync(join(project.workspace_path,'external_ai',record.id+'.md'),'utf8').includes('采纳项'));
    }
    assert.equal(intents.size,9);
  } finally { await app.stop(); rmSync(dir,{recursive:true,force:true}); }
});
