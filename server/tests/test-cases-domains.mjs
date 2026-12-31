import test from 'node:test';
import assert from 'node:assert/strict';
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

test('双领域通用性验证：视觉（秸秆覆盖率）与系统（缓存策略）全链路可复算与返修证据链', async () => {
  const dataDir = makeTempDir('wb-domains-');
  const wb = createWorkbenchServer({ dataDir, port: 0 });
  try {
    // =========================================================================
    // 案例 1：视觉领域 — 秸秆覆盖率（单帧 vs 滑动平均 vs 质量自适应时序融合）
    // =========================================================================
    const visionProj = wb.agentEngine.createProject({
      title: '视觉案例：农田秸秆覆盖率质量自适应时序融合',
      direction: '比较单帧估计、滑动平均与质量自适应时序融合，按拍摄批次划分，主指标为 MAE（百分点）',
      mode: 'cross_device'
    }).project;

    // 导入视觉领域 Skill（不改写核心流程，仅通过 Skill 和评测脚本切换领域）
    const visionSkill = wb.extensionRegistry.installExtension({
      kind: 'skill',
      scope: 'project',
      project_id: visionProj.id,
      source_type: 'local_dir',
      source_uri: path.join(PROJECT_ROOT, 'cases/vision-straw-coverage')
    });

    const vRun = await wb.agentEngine.runStage({
      projectId: visionProj.id,
      stageKey: '05_experiment',
      providerId: 'prov_offline_test',
      modelId: 'deterministic-research-sim-v1',
      tools: [visionSkill.id],
      toolLabel: 'Python 真实评测脚本 + vision-straw-coverage-eval',
      seed: 2026,
      dataVersion: 'synthetic-straw-coverage-batches-v1',
      scriptExecution: {
        command: 'python3',
        args: [path.join(PROJECT_ROOT, 'cases/vision-straw-coverage/eval_straw.py'), '--window', '3', '--quality-power', '2.0']
      }
    });

    assert.equal(vRun.ok, true);
    assert.ok(vRun.metrics, '必须返回真实可复算的 Python 脚本指标');
    const maeSingle = vRun.metrics.summary.single_frame.mae_pct_points;
    const maeAvg = vRun.metrics.summary.sliding_avg.mae_pct_points;
    const maeQA = vRun.metrics.summary.quality_adaptive.mae_pct_points;
    assert.ok(maeQA < maeAvg && maeAvg < maeSingle, `质量自适应融合 MAE(${maeQA}) 应优于滑动平均(${maeAvg})和单帧(${maeSingle})`);

    // 建立双向论文证据链：数据划分 -> 实验运行 -> 论文表1数字
    wb.evidenceGraph.addLink({
      projectId: visionProj.id,
      sourceType: 'data_split',
      sourceId: 'split_capture_batch_v1',
      sourceLabel: '按拍摄批次划分（B01-B02训练 / B03-B04测试）',
      targetType: 'experiment_run',
      targetId: vRun.runId,
      targetLabel: '质量自适应时序融合主实验',
      relation: 'feeds_data'
    });
    wb.evidenceGraph.addLink({
      projectId: visionProj.id,
      sourceType: 'experiment_run',
      sourceId: vRun.runId,
      sourceLabel: `Run ${vRun.runId}`,
      targetType: 'table_cell',
      targetId: 'table1_qa_mae',
      targetLabel: `表1 质量自适应 MAE = ${maeQA} 百分点`,
      relation: 'produces_metric',
      quoteOrMetric: `MAE=${maeQA} pp`
    });

    // 从论文主表数字反向追溯到原始 Run ID 与数据划分
    const trace = wb.evidenceGraph.traceBackward(visionProj.id, 'table1_qa_mae');
    assert.equal(trace.contributingRuns.length, 1);
    assert.equal(trace.contributingRuns[0].id, vRun.runId);
    assert.ok(trace.links.some((l) => l.source_id === 'split_capture_batch_v1'));

    // 冻结原投稿版快照，然后模拟审稿意见发起定向补实验（window=5）
    const snap = wb.agentEngine.createSubmissionSnapshot({ projectId: visionProj.id, label: 'cvpr-sub-v1' });
    assert.equal(snap.ok, true);
    assert.equal(snap.snapshot.readonly, true);

    const vSuppRun = await wb.agentEngine.runStage({
      projectId: visionProj.id,
      stageKey: '09_submission',
      providerId: 'prov_offline_test',
      modelId: 'deterministic-research-sim-v1',
      toolLabel: '返修补实验 (window=5)',
      parentRunId: vRun.runId,
      scriptExecution: {
        command: 'python3',
        args: [path.join(PROJECT_ROOT, 'cases/vision-straw-coverage/eval_straw.py'), '--window', '5', '--quality-power', '2.0']
      }
    });
    assert.equal(vSuppRun.ok, true);
    wb.evidenceGraph.addLink({
      projectId: visionProj.id,
      sourceType: 'experiment_run',
      sourceId: vSuppRun.runId,
      targetType: 'rebuttal_item',
      targetId: 'reviewer2_q1',
      targetLabel: '审稿人2问题1：扩大时序窗口至5帧的敏感性',
      relation: 'addresses_review',
      quoteOrMetric: `window=5 MAE=${vSuppRun.metrics.summary.quality_adaptive.mae_pct_points} pp`
    });
    const revTrace = wb.evidenceGraph.traceBackward(visionProj.id, 'reviewer2_q1');
    assert.equal(revTrace.contributingRuns[0].id, vSuppRun.runId);

    // =========================================================================
    // 案例 2：计算机系统领域 — 缓存淘汰策略对比（无需改动任何核心代码）
    // =========================================================================
    const sysProj = wb.agentEngine.createProject({
      title: '系统案例：抗扫描污染缓存策略对比（LRU vs TinyLFU）',
      direction: '在同一访问轨迹下比较延迟、命中率与吞吐量',
      mode: 'local'
    }).project;

    const sysSkill = wb.extensionRegistry.installExtension({
      kind: 'skill',
      scope: 'project',
      project_id: sysProj.id,
      source_type: 'local_dir',
      source_uri: path.join(PROJECT_ROOT, 'cases/systems-cache-policy')
    });

    const sRun = await wb.agentEngine.runStage({
      projectId: sysProj.id,
      stageKey: '05_experiment',
      providerId: 'prov_offline_test',
      modelId: 'deterministic-research-sim-v1',
      tools: [sysSkill.id],
      toolLabel: 'Python 真实评测脚本 + systems-cache-policy-eval',
      seed: 7,
      dataVersion: 'synthetic-cache-access-trace-v1',
      scriptExecution: {
        command: 'python3',
        args: [path.join(PROJECT_ROOT, 'cases/systems-cache-policy/eval_cache.py')]
      }
    });

    assert.equal(sRun.ok, true);
    assert.ok(sRun.metrics.results.tinylfu.hit_rate > sRun.metrics.results.lru.hit_rate, 'TinyLFU 命中率应高于 LRU');
    assert.ok(sRun.metrics.results.tinylfu.avg_latency_ms < sRun.metrics.results.lru.avg_latency_ms, 'TinyLFU 平均延迟应低于 LRU');
    assert.ok(sRun.metrics.results.tinylfu.throughput_ops_per_sec > sRun.metrics.results.lru.throughput_ops_per_sec, 'TinyLFU 吞吐量应高于 LRU');
  } finally {
    await wb.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
