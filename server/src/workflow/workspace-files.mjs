import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nowIso } from '../db.mjs';

export function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return '';
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function ensureProjectWorkspace(workspacePath, projectMeta) {
  fs.mkdirSync(workspacePath, { recursive: true });
  for (const dir of ['stages', 'artifacts', 'evidence', 'external_ai', 'snapshots', 'scripts']) {
    fs.mkdirSync(path.join(workspacePath, dir), { recursive: true });
  }
  const projectManifestPath = path.join(workspacePath, 'project.manifest.json');
  if (!fs.existsSync(projectManifestPath)) {
    atomicWriteFile(projectManifestPath, JSON.stringify({
      schemaVersion: '1.0.0',
      id: projectMeta.id,
      title: projectMeta.title,
      direction: projectMeta.direction,
      mode: projectMeta.mode,
      createdAt: projectMeta.created_at || nowIso(),
      updatedAt: nowIso()
    }, null, 2));
  }
  const gitignorePath = path.join(workspacePath, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    atomicWriteFile(gitignorePath, [
      '# 默认保护凭据、原始大数据、模型权重与大型日志',
      '.env',
      '*.key',
      '*.pem',
      'data/raw/**',
      'checkpoints/**',
      '*.pt',
      '*.pth',
      '*.ckpt',
      '*.safetensors',
      'logs/*.large.log'
    ].join('\n') + '\n');
  }
}

/**
 * 写入某个阶段候选版本的交接正文（Markdown）与结构化索引（manifest.json）。
 * 任何新会话或更换模型后，只读这两个文件即可还原研究上下文、取舍与下游约束。
 */
export function writeCandidateHandoff({
  workspacePath,
  stageKey,
  stageName,
  versionNum,
  candidateId,
  runId,
  goal,
  inputVersions,
  toolLabel,
  providerSummary,
  executionLocation,
  bodyMarkdown,
  artifacts,
  evidenceItems,
  openIssues,
  parentCandidateId,
  promptVersions
}) {
  const stageDir = path.join(workspacePath, 'stages', stageKey, `v${versionNum}_${candidateId}`);
  fs.mkdirSync(stageDir, { recursive: true });

  const manifest = {
    schemaVersion: '1.0.0',
    candidateId,
    runId,
    stageKey,
    stageName,
    versionNum,
    parentCandidateId: parentCandidateId || null,
    goal,
    inputVersions: inputVersions || [],
    toolLabel: toolLabel || 'default',
    providerSummary: providerSummary || {},
    executionLocation: executionLocation || 'local_mac',
    promptVersions: promptVersions || {},
    artifacts: artifacts || [],
    evidenceItems: evidenceItems || [],
    openIssues: openIssues || [],
    approval: null,
    rejectedAlternatives: [],
    downstreamConstraints: [],
    createdAt: nowIso(),
    updatedAt: nowIso()
  };

  const mdLines = [
    `# 阶段交接文档：${stageName}（v${versionNum} / ${candidateId}）`,
    ``,
    `- **阶段键**：\`${stageKey}\``,
    `- **运行编号**：\`${runId}\``,
    `- **执行工具**：${toolLabel || '默认流程'}`,
    `- **执行位置**：${executionLocation || 'local_mac'}`,
    `- **生成时间**：${manifest.createdAt}`,
    `- **审核状态**：待人工审核`,
    ``,
    `## 本步目标`,
    goal,
    ``,
    `## 上游输入版本`,
    ...(manifest.inputVersions.length
      ? manifest.inputVersions.map((i) => `- \`${i.stageKey}\` -> v${i.versionNum} (\`${i.candidateId}\`)`)
      : ['- 无上游阶段输入（起始阶段）']),
    ``,
    `## 候选成果正文`,
    bodyMarkdown,
    ``,
    `## 产物清单`,
    ...(manifest.artifacts.length
      ? manifest.artifacts.map((a) => `- \`${a.path}\` (${a.kind || 'file'}, sha256: \`${(a.sha256 || '').slice(0, 12) || 'n/a'}\`)`)
      : ['- 无附加产物文件']),
    ``,
    `## 证据条目`,
    ...(manifest.evidenceItems.length
      ? manifest.evidenceItems.map((e) => `- [${e.origin || 'internal'}] ${e.summary}${e.sourceRef ? ` (${e.sourceRef})` : ''}`)
      : ['- 暂无显式证据条目']),
    ``,
    `## 尚存问题与不确定性`,
    ...(manifest.openIssues.length
      ? manifest.openIssues.map((q) => `- ${q}`)
      : ['- 暂无记录的未决问题'])
  ];

  const handoffMdPath = path.join(stageDir, 'handoff.md');
  const manifestPath = path.join(stageDir, 'manifest.json');
  atomicWriteFile(handoffMdPath, mdLines.join('\n') + '\n');
  atomicWriteFile(manifestPath, JSON.stringify(manifest, null, 2));

  return { handoffMdPath, manifestPath, stageDir, manifest };
}

/**
 * 人工批准候选版本时，同步将批准决定、理由、被放弃方案及下一步约束写入交接文件，
 * 并更新该阶段的 `APPROVED_CURRENT.json` 指针，确保换模型或重启后可读。
 */
export function recordApprovalInWorkspace({
  workspacePath,
  stageKey,
  handoffMdPath,
  manifestPath,
  approvalRecord,
  rejectedCandidates
}) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.approval = {
    approvalId: approvalRecord.id,
    action: approvalRecord.action,
    rationale: approvalRecord.rationale,
    feedback: approvalRecord.feedback,
    constraints: approvalRecord.constraints || [],
    deviceId: approvalRecord.device_id,
    approvedAt: approvalRecord.created_at
  };
  manifest.rejectedAlternatives = (rejectedCandidates || []).map((c) => ({
    candidateId: c.id,
    versionNum: c.version_num,
    title: c.title,
    toolLabel: c.tool_label,
    reason: '用户在人工审核点选择了其他候选版本'
  }));
  manifest.downstreamConstraints = approvalRecord.constraints || [];
  manifest.updatedAt = nowIso();
  atomicWriteFile(manifestPath, JSON.stringify(manifest, null, 2));

  const appendBlock = [
    ``,
    `---`,
    `## 人工审核决定（已批准）`,
    `- **审核编号**：\`${approvalRecord.id}\``,
    `- **审核动作**：${approvalRecord.action === 'approve_and_next' ? '通过并开始下一步' : '仅通过'}`,
    `- **审核时间**：${approvalRecord.created_at}`,
    `- **批准理由**：${approvalRecord.rationale || '（未填）'}`,
    `- **修改意见**：${approvalRecord.feedback || '（无）'}`,
    `- **下一步约束**：${(approvalRecord.constraints || []).length ? approvalRecord.constraints.join('；') : '（无）'}`,
    `- **已放弃的同阶段候选**：${manifest.rejectedAlternatives.length ? manifest.rejectedAlternatives.map((r) => `v${r.versionNum}(${r.toolLabel})`).join(', ') : '无'}`
  ].join('\n') + '\n';

  const existingMd = fs.readFileSync(handoffMdPath, 'utf8');
  const updatedMd = existingMd.replace('- **审核状态**：待人工审核', '- **审核状态**：已批准') + appendBlock;
  atomicWriteFile(handoffMdPath, updatedMd);

  const pointerPath = path.join(workspacePath, 'stages', stageKey, 'APPROVED_CURRENT.json');
  atomicWriteFile(pointerPath, JSON.stringify({
    stageKey,
    approvedCandidateId: manifest.candidateId,
    approvedVersionNum: manifest.versionNum,
    handoffMdPath,
    manifestPath,
    approval: manifest.approval,
    rejectedAlternatives: manifest.rejectedAlternatives,
    updatedAt: nowIso()
  }, null, 2));

  return pointerPath;
}

/**
 * 新会话或切换模型时，仅通过工作区磁盘文件重建上游已批准上下文与决策历史。
 */
export function readApprovedContextFromWorkspace(workspacePath, stageKeys) {
  const summaries = [];
  for (const key of stageKeys) {
    const pointerPath = path.join(workspacePath, 'stages', key, 'APPROVED_CURRENT.json');
    if (!fs.existsSync(pointerPath)) continue;
    try {
      const pointer = JSON.parse(fs.readFileSync(pointerPath, 'utf8'));
      const root = fs.realpathSync(path.join(workspacePath, 'stages', key)) + path.sep;
      for (const file of [pointer.manifestPath, pointer.handoffMdPath]) {
        if (!fs.realpathSync(file).startsWith(root)) throw new Error('交接路径不属于本阶段');
      }
      const manifest = JSON.parse(fs.readFileSync(pointer.manifestPath, 'utf8'));
      if (manifest.candidateId !== pointer.approvedCandidateId) throw new Error('交接版本不符');
      const md = fs.readFileSync(pointer.handoffMdPath, 'utf8');
      const start = md.indexOf('## 候选成果正文\n');
      const end = md.lastIndexOf('\n## 产物清单');
      if (start < 0 || end <= start) throw new Error('缺少候选正文');
      const mdPreview = md.slice(start + '## 候选成果正文\n'.length, end);
      summaries.push({
        stageKey: key,
        candidateId: pointer.approvedCandidateId,
        versionNum: pointer.approvedVersionNum,
        rationale: pointer.approval?.rationale || '',
        feedback: pointer.approval?.feedback || '',
        constraints: pointer.approval?.constraints || [],
        rejectedAlternatives: pointer.rejectedAlternatives || [],
        artifacts: manifest?.artifacts || [],
        handoffExcerpt: mdPreview
      });
    } catch (error) {
      throw new Error(key + ' 阶段已批准的交接文件无法读取：' + error.message);
    }
  }
  return summaries;
}

/**
 * 对比磁盘交接文件与数据库索引的一致性，返回缺失或漂移项。
 */
export function auditWorkspaceConsistency(workspacePath, dbCandidates) {
  const issues = [];
  for (const cand of dbCandidates) {
    if (!fs.existsSync(cand.handoff_md_path)) {
      issues.push({ candidateId: cand.id, type: 'missing_handoff_md', path: cand.handoff_md_path });
    }
    if (!fs.existsSync(cand.manifest_path)) {
      issues.push({ candidateId: cand.id, type: 'missing_manifest', path: cand.manifest_path });
    }
  }
  return {
    consistent: issues.length === 0,
    checkedCount: dbCandidates.length,
    issues
  };
}
