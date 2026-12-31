import { createWorkbenchServer as createServer } from '../src/index.mjs';
import { executeModelCall } from '../src/providers/llm-client.mjs';
export function createWorkbenchServer(options) {
  const wb = createServer(options);
  const now = new Date().toISOString();
    // 4. 离线可重复测试执行器（明确标记为离线测试，不冒充真实订阅/API）
    wb.db.db.prepare(`
      INSERT OR IGNORE INTO providers (
        id, name, vendor, channel_type, host_scope, base_url, credential_ref,
        models_json, quota_json, compatibility_note, enabled, status, last_tested_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'prov_offline_test',
      '离线测试执行器（明确标记为模拟测试）',
      'LocalTest',
      'offline_test',
      'any',
      'local://offline-test-executor',
      'none',
      JSON.stringify([
        { id: 'deterministic-research-sim-v1', name: '确定性测试执行器 v1', supportsReasoningEffort: false, contextWindow: 128000 },
        { id: 'deterministic-critic-sim-v1', name: '确定性评审测试执行器 v1', supportsReasoningEffort: true, contextWindow: 128000 }
      ]),
      JSON.stringify({ plan: '离线测试（不计入真实个人费用）', remaining: 'unlimited', resetAt: null, quotaSource: 'local_test' }),
      '用于离线集成测试与流程演示，事件均标记 is_demo=1，不混入个人真实统计。',
      1,
      'ready',
      now,
      now
    );
  wb.agentEngine.defaultProviderId = 'prov_offline_test';
  wb.agentEngine.defaultModelId = 'deterministic-research-sim-v1';
  wb.agentEngine.modelCall = async (options) => {
    const {provider,stageKey,toolLabel,modelId,userPrompt} = options;
    const startedAt = Date.now();
  // 1. 离线测试执行器（用于可重复离线集成测试，明确标记）
  if (provider.channel_type === 'offline_test') {
    const output = buildDeterministicStageOutput({ stageKey, toolLabel, modelId, userPrompt });
    return {
      text: output.markdown,
      summary: output.summary,
      evidenceItems: output.evidenceItems,
      openIssues: output.openIssues,
      usage: {
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        reasoningTokens: null
      },
      costUsd: null,
      usageSource: 'local_test',
      isDemo: true,
      durationMs: Date.now() - startedAt
    };
  }

    return executeModelCall(options);
  };
  return wb;
}

function buildDeterministicStageOutput({ stageKey, toolLabel, modelId, userPrompt }) {
  const snippet = (userPrompt || '').slice(0, 180).replace(/\n+/g, ' ');
  const markdown = [
    `### 候选方案（执行器：${modelId} ｜ 工具组合：${toolLabel}）`,
    ``,
    `> 注：本输出由明确标记的离线测试执行器生成，用于端到端流程与工作区交接验证。`,
    ``,
    `#### 1. 任务上下文承接`,
    `已读取上游工作区交接摘要：${snippet}`,
    ``,
    `#### 2. 阶段核心产出（${stageKey}）`,
    `- **方案核心**：围绕当前研究方向形成结构化推进方案，明确实验边界、评测指标与风险控制。`,
    `- **差异化亮点**：相比常规基线，强调严格数据划分隔离、可复算脚本与双向证据绑定。`,
    `- **可验证检查点**：所有关键数值均由独立评测脚本产出并记录 Run ID 与 Git Commit。`,
    ``,
    `#### 3. 审核建议`,
    `请核对本候选的范围与约束；若采纳请点击「仅通过」或「通过并开始下一步」，或切换其他工具从此版本并行试跑。`
  ].join('\n');

  return {
    markdown,
    summary: `[${toolLabel}] 已生成 ${stageKey} 阶段候选方案（${modelId}），待人工审核。`,
    evidenceItems: [
      {
        origin: 'internal_experiment',
        summary: `${stageKey} 由 ${toolLabel} 生成并通过基础结构核查`,
        sourceRef: `tool:${toolLabel}`
      }
    ],
    openIssues: [
      '如需真实外部模型推理，请在设置中配置本机 Codex 订阅或 API Key 后重新运行。'
    ]
  };
}
