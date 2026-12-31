import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkbenchServer } from './workbench-fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('用例：服务重启作业核验、换服转发配置、问其他AI脱敏、跨端去重统计与备份恢复', async () => {
  const dataDir = makeTempDir('wb-srv-');
  const restoreDir = makeTempDir('wb-restore-');
  const archiveFile = path.join(os.tmpdir(), `wb-bak-${Date.now()}.tar.gz`);

  let wb = createWorkbenchServer({ dataDir, port: 0 });

  try {
    assert.deepEqual(wb.sshManager.listServers(), []);

    const addedSrv = wb.sshManager.addServer({
      name: 'Beijing GPU 节点',
      ssh_alias: 'beijing-gpu',
      host: 'beijing-gpu',
      tunnel_local_port: 18925
    });
    assert.equal(addedSrv.ssh_alias, 'beijing-gpu');

    const fwd = wb.sshManager.startLinkForwarding(addedSrv.id);
    assert.equal(fwd.ok, true);
    assert.equal(fwd.localPort, 18925);

    const plan = wb.sshManager.getDeployPlan(addedSrv.id);
    assert.ok(plan.dataProtectionPolicy.includes('绝不删除或覆盖'));

    // 2. 问其他 AI：验证脱敏（自动清除疑似 API Key）与部分采纳
    const { project } = wb.agentEngine.createProject({ title: '统计与备份课题', direction: '验证跨端统计与恢复' });
    const draft = wb.externalAI.draftPrompt({
      project,
      stageKey: '04_innovation',
      stageName: '找创新点',
      intent: 'challenge_innovation',
      targetService: 'Gemini',
      selectedFiles: [{ label: 'notes.md', content: '思路概要，切勿泄露 sk-secret1234567890abcdef' }],
      userQuestion: '请指出漏洞'
    });
    assert.ok(!draft.prompt_text.includes('sk-secret1234567890abcdef'), '对外提问稿必须脱敏密钥');
    assert.ok(!draft.prompt_text.includes('你是科研 Agent 工作台的主 Agent'), '对外提问稿不得泄露主 Agent 内部指令');

    const rec = wb.externalAI.recordResponse(draft.id, {
      responseText: '建议1：补充消融实验。\n\n建议2：增加跨数据集验证。',
      captureMethod: 'mac_region_selection',
      adoptedItems: ['建议1：补充消融实验'],
      workspacePath: project.workspace_path
    });
    assert.equal(rec.segments.length, 2);
    assert.equal(rec.adoptedItems.length, 1);

    // 3. 用量统计：跨端重复上报只计一次、演示数据不混入真实统计、未知 Token 保持未知
    const r1 = wb.analytics.recordUsageEvent({
      eventDedupKey: 'cross_device_run_001',
      projectId: project.id,
      runId: 'run_real_1',
      providerId: 'prov_openai_api',
      channelType: 'api_key',
      modelId: 'gpt-5',
      inputTokens: 1200,
      outputTokens: 300,
      usageSource: 'provider_reported',
      isDemo: false
    });
    const r2 = wb.analytics.recordUsageEvent({
      eventDedupKey: 'cross_device_run_001',
      projectId: project.id,
      runId: 'run_real_1',
      providerId: 'prov_openai_api',
      channelType: 'api_key',
      modelId: 'gpt-5',
      inputTokens: 1200,
      outputTokens: 300,
      usageSource: 'provider_reported',
      isDemo: false
    });
    wb.analytics.recordUsageEvent({
      eventDedupKey: 'demo_run_999',
      projectId: project.id,
      runId: 'run_demo_1',
      channelType: 'offline_test',
      inputTokens: 99999,
      outputTokens: 99999,
      isDemo: true
    });
    wb.analytics.recordUsageEvent({
      eventDedupKey: 'unknown_tok_run_002',
      projectId: project.id,
      runId: 'run_sub_1',
      channelType: 'subscription',
      inputTokens: null,
      outputTokens: null,
      usageSource: 'unknown',
      isDemo: false
    });

    assert.equal(r1.recorded, true);
    assert.equal(r2.deduplicated, true);
    const dash = wb.analytics.getDashboard({ includeDemo: false });
    assert.equal(dash.summary.knownTotalTokens, 1500);
    assert.equal(dash.summary.unknownTokenEventCount, 1);

    // 4. 个人科研主页私有分享范围校验 + 撤销
    const shared = wb.analytics.setShareState({ enabled: true, fields: ['nickname', 'research_areas'] });
    const pubView = wb.analytics.getPublicSharedView(shared.share_token);
    assert.ok(pubView.nickname);
    assert.equal(pubView.knownCostUsd, undefined);
    wb.analytics.setShareState({ enabled: false });
    assert.equal(wb.analytics.getPublicSharedView(shared.share_token), null);

    // 5. 模拟运行中远端作业在服务重启后被安全标记为 disconnected（不自动重跑）
    wb.db.db.prepare(`
      INSERT INTO runs (id, project_id, stage_key, status, executor_host, remote_job_id, started_at)
      VALUES ('run_inflight_remote', ?, '05_experiment', 'running', 'remote_server', 'srv_shanghai_default:run_inflight_remote:pid_999', '2026-11-25T00:00:00Z')
    `).run(project.id);

    await wb.stop();

    // 重启服务端实例并核验
    wb = createWorkbenchServer({ dataDir, port: 0 });
    const recoveredRun = wb.db.db.prepare('SELECT status FROM runs WHERE id = ?').get('run_inflight_remote');
    assert.equal(recoveredRun.status, 'disconnected');
    await wb.stop();

    // 6. 执行真实备份与恢复脚本并验证完整性
    execFileSync('bash', [path.join(PROJECT_ROOT, 'scripts/backup.sh'), dataDir, archiveFile], { encoding: 'utf8' });
    assert.ok(fs.existsSync(archiveFile));
    const restoreOut = execFileSync('bash', [path.join(PROJECT_ROOT, 'scripts/restore.sh'), archiveFile, restoreDir], { encoding: 'utf8' });
    const restoreJson = JSON.parse(restoreOut);
    assert.equal(restoreJson.status, 'verified_complete');
    assert.ok(fs.existsSync(path.join(restoreDir, 'workbench.db')));
  } finally {
    try { await wb.stop(); } catch { /* ignore */ }
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(restoreDir, { recursive: true, force: true });
    if (fs.existsSync(archiveFile)) fs.rmSync(archiveFile, { force: true });
  }
});
