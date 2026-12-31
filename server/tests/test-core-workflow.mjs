import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkbenchServer } from './workbench-fixture.mjs';
import { readApprovedContextFromWorkspace } from '../src/workflow/workspace-files.mjs';
import { ProjectGitManager } from '../src/git/repo-manager.mjs';
import { GitHubSync } from '../src/git/github-sync.mjs';
import { runLocalEnvironmentCheck, checkStageReadiness } from '../src/env/doctor.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('用例1-3：环境检查（缺LaTeX不阻塞文献阶段）、主Agent多候选、换工具比较与换模型承接', async () => {
  const dataDir = makeTempDir('wb-core-');
  const wb = createWorkbenchServer({ dataDir, port: 0 });
  try {
    // 1. 环境检查：缺少 LaTeX 不阻塞 02_lit_search
    const envReport = runLocalEnvironmentCheck();
    const litReady = checkStageReadiness(envReport, '02_lit_search');
    assert.equal(litReady.ready, true, '缺少 LaTeX 不得阻塞文献检索阶段');

    // 2. 创建课题
    const { project } = wb.agentEngine.createProject({
      title: '多工具对比与跨模型交接测试课题',
      direction: '验证工作区文件交接与多候选审核机制',
      mode: 'cross_device'
    });
    assert.equal(project.stages.length, 9);

    // 3. 同一基线使用两个不同工具并行试跑，生成两个独立候选版本
    const runA = await wb.agentEngine.runStage({
      projectId: project.id,
      stageKey: '01_topic',
      providerId: 'prov_offline_test',
      modelId: 'deterministic-research-sim-v1',
      toolLabel: 'Codex + ARIS',
      userInstruction: '聚焦可复现实验边界'
    });
    assert.equal(runA.ok, true);
    assert.equal(runA.versionNum, 1);

    const runB = await wb.agentEngine.runStage({
      projectId: project.id,
      stageKey: '01_topic',
      providerId: 'prov_offline_test',
      modelId: 'deterministic-critic-sim-v1',
      toolLabel: 'AutoResearchClaw 独立探索',
      parentCandidateId: runA.candidateId,
      userInstruction: '从反例角度探索选题'
    });
    assert.equal(runB.ok, true);
    assert.equal(runB.versionNum, 2);
    assert.notEqual(runA.gitCommit, runB.gitCommit);

    // 4. 用户仅采纳候选 v2 并记录理由与下游约束；验证「仅通过」停在原处不自动触发下一步
    const appr = await wb.agentEngine.approveCandidate({
      projectId: project.id,
      stageKey: '01_topic',
      candidateId: runB.candidateId,
      action: 'approve_only',
      rationale: 'v2 明确给出了证伪边界，更适合后续实验',
      feedback: '下游检索需涵盖近三年顶会',
      constraints: ['严格去重', '记录检索日期'],
      deviceId: 'mac_app'
    });
    assert.equal(appr.ok, true);
    assert.equal(appr.nextRunResult, null);

    // 5. 换模型后，仅从工作区磁盘文件即可还原已选方案、被放弃方案与批准理由
    const ctx = readApprovedContextFromWorkspace(project.workspace_path, ['01_topic']);
    assert.equal(ctx.length, 1);
    assert.equal(ctx[0].candidateId, runB.candidateId);
    assert.equal(ctx[0].rationale, 'v2 明确给出了证伪边界，更适合后续实验');
    assert.equal(ctx[0].rejectedAlternatives.length, 1);
    assert.equal(ctx[0].rejectedAlternatives[0].candidateId, runA.candidateId);

    // 6. 陈旧审核保护：不能用旧版本 v1 覆盖已批准的 v2
    const staleAttempt = await wb.agentEngine.approveCandidate({
      projectId: project.id,
      stageKey: '01_topic',
      candidateId: runA.candidateId,
      action: 'approve_only',
      rationale: '尝试覆盖'
    });
    assert.equal(staleAttempt.ok, false);
    assert.equal(staleAttempt.code, 'stale_candidate_version');

    // 7. 模拟两端并发点击「通过并开始下一步」：幂等锁确保只创建一个后继运行
    const [p1, p2] = await Promise.all([
      wb.agentEngine.approveCandidate({
        projectId: project.id,
        stageKey: '01_topic',
        candidateId: runB.candidateId,
        action: 'approve_and_next',
        rationale: 'Mac 批准并继续',
        deviceId: 'mac'
      }),
      wb.agentEngine.approveCandidate({
        projectId: project.id,
        stageKey: '01_topic',
        candidateId: runB.candidateId,
        action: 'approve_and_next',
        rationale: 'Web 同时批准并继续',
        deviceId: 'windows_web'
      })
    ]);
    assert.equal(p1.ok, true);
    assert.equal(p2.ok, true);
    assert.ok(p1.deduplicated || p2.deduplicated, '两端并发批准必须有一方被幂等去重');

    const projAfter = wb.agentEngine.getProject(project.id);
    const stage2Runs = projAfter.runs.filter((r) => r.stage_key === '02_lit_search');
    assert.equal(stage2Runs.length, 1, '两台设备同时批准同一候选，只能创建一个后继运行');
  } finally {
    await wb.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('用例：Git 历史保留、未提交修改保护、敏感文件拦截、订阅防静默回退与退回标脏', async () => {
  const dataDir = makeTempDir('wb-git-');
  const existingRepo = makeTempDir('wb-existing-repo-');
  const wb = createWorkbenchServer({ dataDir, port: 0 });
  try {
    // 1. 预先建立一个带历史提交的仓库，验证导入保留历史
    const preGit = new ProjectGitManager(existingRepo);
    preGit.initOrAttach();
    fs.writeFileSync(path.join(existingRepo, 'legacy_note.md'), '# 历史研究笔记\n');
    preGit.commitScopedPaths(['legacy_note.md'], 'feat: 既有历史提交');
    const prevCommit = preGit.getHeadCommit();

    const { project, gitInit } = wb.agentEngine.createProject({
      title: '导入既有仓库课题',
      direction: '验证 Git 历史保留与防覆盖',
      existingRepoPath: existingRepo
    });
    assert.equal(gitInit.mode, 'attached_existing');
    assert.ok(preGit.getCommitCount() >= 2);

    // 2. 创建未提交的用户修改，验证开分支时不会覆盖用户修改
    fs.writeFileSync(path.join(existingRepo, 'user_wip.py'), 'print("unsaved")\n');
    const branchRes = preGit.branchFromCommit('exp-branch', prevCommit);
    assert.equal(branchRes.ok, false);
    assert.equal(branchRes.conflictProtection, true);

    // 3. GitHub 推送前安全扫描拦截 .env 敏感文件
    fs.writeFileSync(path.join(existingRepo, '.env'), 'OPENAI_API_KEY=sk-testsecret1234567890\n');
    const gh = new GitHubSync();
    const pushRes = await gh.pushProject(existingRepo);
    assert.equal(pushRes.ok, false);
    assert.equal(pushRes.blocked, true);
    assert.equal(pushRes.reason, 'sensitive_files_detected');

    // 4. 禁止静默回退：订阅耗尽时拒绝自动切 API Key；Mac 离线时准确提示等待 Mac 上线
    wb.providerManager.updateProvider('prov_codex_local_sub', { status: 'quota_exhausted' });
    const exhaustedRun = await wb.agentEngine.runStage({
      projectId: project.id,
      stageKey: '01_topic',
      providerId: 'prov_codex_local_sub',
      modelId: 'gpt-5.3-codex',
      agentHost: 'local_mac',
      macOnline: true
    });
    assert.equal(exhaustedRun.ok, false);
    assert.equal(exhaustedRun.code, 'quota_exhausted_no_silent_fallback');

    wb.providerManager.updateProvider('prov_codex_local_sub', { status: 'ready' });
    const offlineMacRun = await wb.agentEngine.runStage({
      projectId: project.id,
      stageKey: '01_topic',
      providerId: 'prov_codex_local_sub',
      modelId: 'gpt-5.3-codex',
      agentHost: 'remote_server',
      macOnline: false
    });
    assert.equal(offlineMacRun.ok, false);
    assert.equal(offlineMacRun.status, 'waiting_host');
    assert.equal(offlineMacRun.code, 'waiting_mac_online');

    // 5. 退回规则：纯措辞修改不标脏下游，实质性修改数据划分标脏下游
    const wordingRollback = wb.agentEngine.rollbackToStage({
      projectId: project.id,
      targetStageKey: '05_experiment',
      changeType: 'wording_only',
      reason: '修正图表标题措辞'
    });
    assert.equal(wordingRollback.markedStaleStages.length, 0);

    const splitRollback = wb.agentEngine.rollbackToStage({
      projectId: project.id,
      targetStageKey: '05_experiment',
      changeType: 'substantive',
      reason: '重新按拍摄批次划分数据'
    });
    assert.ok(splitRollback.markedStaleStages.includes('06_verify'));
    assert.ok(splitRollback.markedStaleStages.includes('07_synthesize'));
    assert.ok(splitRollback.markedStaleStages.includes('08_writing'));
  } finally {
    await wb.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(existingRepo, { recursive: true, force: true });
  }
});
