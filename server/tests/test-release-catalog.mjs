import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchServer } from '../src/index.mjs';
import { composeInternalAgentPrompt } from '../src/workflow/prompts.mjs';

test('正式服务仅提供真实模型，九个阶段和中文扩展目录通过公开接口可用', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'workbench-release-'));
  const app = createWorkbenchServer({dataDir, port:0});
  try {
    const {port} = await app.start();
    const read = async route => (await fetch(`http://127.0.0.1:${port}/api/${route}`)).json();
    const {providers} = await read('providers');
    assert.ok(providers.some(p => p.channel_type === 'subscription'));
    assert.ok(providers.every(p => p.channel_type !== 'offline_test'));
    assert.equal((await fetch('http://127.0.0.1:'+port+'/api/servers')).status,404);
    const {stages,prompts} = await read('workflow/stages');
    assert.equal(stages.length, 9);
    for (const stage of stages) {
      const {systemPrompt} = composeInternalAgentPrompt({stageKey:stage.key,project:{title:'缓存策略',direction:'系统性能'}});
      for (const text of [prompts.global.content, prompts.stages[stage.key].procedure, ...stage.deliverables, stage.failureRecovery]) {
        assert.ok(systemPrompt.includes(text));
      }
    }
    const {extensions,popularCatalog} = await read('extensions');
    assert.ok(extensions.some(e=>e.id==='ext_skill_research-pathways' && e.supportedStages.length===9));
    assert.equal(extensions.length,20);
    const setup=await read('setup');assert.equal(setup.skills.filter(s=>s.installed).length,4);
    for(let i=0;i<2;i++)assert.equal((await fetch('http://127.0.0.1:'+port+'/api/setup/install',{method:'POST',body:JSON.stringify({slug:'networkx'})})).status,200);
    assert.equal((await read('extensions')).extensions.length,21);
    assert.ok((await read('setup')).skills.find(s=>s.slug==='networkx').installed);
    for (const ext of extensions) {
      assert.match(ext.displayName, /\p{Script=Han}/u);
      assert.match(ext.summary, /\p{Script=Han}/u);
    }
    assert.ok(popularCatalog.every(item => /\p{Script=Han}/u.test(item.name) && item.description));
  } finally {
    await app.stop();
    rmSync(dataDir, {recursive:true, force:true});
  }
});
