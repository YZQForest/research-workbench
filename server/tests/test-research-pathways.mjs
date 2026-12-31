import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbenchServer} from './workbench-fixture.mjs';
import {WORKFLOW_STAGES} from '../src/workflow/stages.mjs';
import {paths,skillID} from '../src/workflow/practice.mjs';

test('每个研究路径覆盖九阶段，当前推荐和备选路线均有可执行做法和原始来源',()=>{
  const all=WORKFLOW_STAGES.flatMap(stage=>stage.desk.actions);
  assert.equal(all.length,21);
  for (const stage of WORKFLOW_STAGES) {
    for(const path of paths) assert.ok(stage.desk.actions.some(a=>a.id===stage.desk.defaults[path.id].action));
    for(const action of stage.desk.actions) {
      const guide=action.practice;
      assert.equal(guide.steps.length,3);
      assert.ok(guide.check && guide.after && guide.deliverable);
      assert.ok(guide.sources.length>=2 && guide.sources.every(s=>s.url.startsWith('https://') && s.lesson));
    }
  }
});

test('按真实批准状态推荐，执行备选路线，记录采用的方法并在重启后保留路径',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'research-paths-'));
  let app=createWorkbenchServer({dataDir:dir,port:0});
  try {
    const {port}=await app.start();
    const {project}=app.agentEngine.createProject({title:'评价方案',direction:'计算机系统'});
    const stage='05_experiment';
    const state=()=>app.agentEngine.getProject(project.id).stages.find(s=>s.stage_key===stage);
    assert.equal(state().recommendation.action,'pilot');
    const requests=[], base=app.agentEngine.modelCall;
    app.agentEngine.modelCall=async opts=>{ requests.push(opts); return base(opts); };
    const run=(actionId,extra={})=>app.agentEngine.runStage({projectId:project.id,stageKey:stage,providerId:'prov_offline_test',modelId:'deterministic-research-sim-v1',guided:true,actionId,tools:['model'],...extra});
    const result=await run('pilot');
    assert.ok(result.ok,result.error);
    assert.ok(requests.at(-1).systemPrompt.includes('最小试验方案、运行记录位置与扩容判据'));
    assert.ok(!requests.at(-1).systemPrompt.includes('校样修正清单'));
    assert.equal(state().recommendation.action,'pilot');
    await app.agentEngine.approveCandidate({projectId:project.id,stageKey:stage,candidateId:result.candidateId,action:'approve_only',rationale:'接受方案'});
    assert.equal(state().recommendation.action,'protocol');
    const alternate=await run('pilot');
    const follow=app.agentEngine.getProject(project.id);
    assert.equal(follow.candidates.find(c=>c.id===alternate.candidateId).parent_candidate_id,result.candidateId);
    assert.ok(requests.at(-1).userPrompt.includes('当前讨论的候选版本'));
    const trace=follow.runs.find(r=>r.id===alternate.runId);
    assert.equal(trace.envSnapshot.practiceAction,'pilot');
    assert.ok(trace.tools.includes(skillID));
    const api='http://127.0.0.1:'+port+'/api/projects/'+project.id+'/research-path';
    assert.ok((await fetch(api,{method:'PUT',body:JSON.stringify({path:'replicate'})})).ok);
    assert.equal(state().recommendation.action,'pilot');
    await assert.rejects(run('proofs'),/不属于/);
    const manual=await run('protocol');
    assert.equal(app.agentEngine.getProject(project.id).runs.find(r=>r.id===manual.runId).envSnapshot.researchPath,'replicate');
    app.db.db.prepare('DELETE FROM extensions WHERE id=?').run(skillID);
    await app.stop();
    app=createWorkbenchServer({dataDir:dir,port:0}); await app.start();
    assert.equal(app.agentEngine.getProject(project.id).researchPath,'replicate');
    assert.ok(app.extensionRegistry.getExtension(skillID)?.enabled);
    app.extensionRegistry.uninstallExtension(skillID);
    await assert.rejects(run('protocol'),/未启用/);
    assert.ok((await run('protocol',{guided:false})).ok);
  } finally { await app.stop(); rmSync(dir,{recursive:true,force:true}); }
});
