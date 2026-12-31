import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkbenchServer} from './workbench-fixture.mjs';
import {WORKFLOW_STAGES} from '../src/workflow/stages.mjs';

test('九阶段逐次审核，检查模型实际输入、研读选段、检索产物、未采纳和待复核版本', async () => {
  const dataDir = mkdtempSync(join(tmpdir(),'stage-context-'));
  const app = createWorkbenchServer({dataDir,port:0});
  try {
    await app.start();
    const engine = app.agentEngine;
    const {project} = engine.createProject({title:'输入交接',direction:'系统研究'});
    app.db.db.prepare('INSERT INTO materials VALUES (?,?,?,?,?)').run('paper',project.id,'论文.txt','P1 原始文献证据。\nP2 不应传入的本页外文字。',new Date().toISOString());
    const observed = [], models = [];
    const baseModel = engine.modelCall;
    engine.modelCall = async opts => {
      observed.push(opts.userPrompt); models.push(opts.modelId);
      const r = await baseModel(opts);
      return {...r,text:(opts.stageKey === '01_topic' ? '甲'.repeat(12100) : '本阶段已验证的研究结果。') + '上游标记_' + opts.stageKey};
    };
    const run = (stage, options={}) => engine.runStage({projectId:project.id,stageKey:stage.key,tools:['model'],...options});
    const first = WORKFLOW_STAGES[0];
    const abandoned = await run(first);
    const path = engine.getProject(project.id).candidates[0].handoff_md_path;
    assert.ok(readFileSync(path,'utf8').includes('上游标记'));
    assert.ok(abandoned.ok);
    const bib='@article{abc, title={Cache scope study}, year={2024}, doi={10.1000/context}}';
    for (const [i,stage] of WORKFLOW_STAGES.entries()) {
      const action = stage.desk.actions[i === 1 ? 1 : 0];
      const options = i === 1 ? {userInstruction:bib} : i === 2 ? {materialIds:['paper'],sourceExcerpt:'P1 原始文献证据。'} : {};
      const modelId=i%2 ? "deterministic-research-sim-v1" : "deterministic-critic-sim-v1";
      const result = await run(stage,{modelId,reasoningEffort:i%2 ? "" : "high",actionId:action.id,...options});
      assert.equal(models.at(-1),modelId);
      if(i===0)assert.ok(observed.at(-1).includes("上游标记_"+stage.key));
      assert.equal(result.ok,true,result.error);
      const actual = observed.at(-1);
      assert.ok(actual.includes(action.instruction));
      for (const previous of WORKFLOW_STAGES.slice(0,i)) assert.ok(actual.includes('上游标记_' + previous.key),previous.name);
      if (i > 1) assert.ok(actual.includes('10.1000/context'));
      if (i === 2) { assert.ok(actual.includes('P1 原始文献证据。')); assert.ok(!actual.includes('P2 不应传入')); }
      const projectNow=engine.getProject(project.id);
      const runRecord=projectNow.runs.find(r=>r.id===result.runId);
      assert.equal(runRecord.envSnapshot.upstream.length,i);
      assert.ok(!runRecord.envSnapshot.upstream.some(x=>x.candidateId===abandoned.candidateId));
      assert.equal((await engine.approveCandidate({projectId:project.id,stageKey:stage.key,candidateId:result.candidateId,action:'approve_only',rationale:'批准 ' + stage.name})).ok,true);
    }
    await assert.rejects(run(first,{actionId:'reading'}),/不属于/);
    await assert.rejects(run(WORKFLOW_STAGES[2],{actionId:'reading'}),/原文/);
    await assert.rejects(run(WORKFLOW_STAGES[2],{actionId:'evidence',materialIds:['paper'],sourceExcerpt:'杜撰的句子'}),/不一致/);
    const pointer = join(project.workspace_path,'stages',first.key,'APPROVED_CURRENT.json');
    renameSync(pointer,pointer+'.backup');
    await assert.rejects(run(WORKFLOW_STAGES[2]),/缺失或不一致/);
    renameSync(pointer+'.backup',pointer);
    engine.rollbackToStage({projectId:project.id,targetStageKey:first.key});
    await run(WORKFLOW_STAGES[8]);
    assert.ok(!observed.at(-1).includes('上游标记_03_lit_read'));
  } finally { await app.stop(); rmSync(dataDir,{recursive:true,force:true}); }
});
