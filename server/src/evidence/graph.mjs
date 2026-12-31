import { newId, nowIso } from '../db.mjs';

/**
 * 双向论文证据链图谱（支持一对多与多对一）：
 * - 正向：data_split / experiment_run / aggregation_script / literature / review_comment
 *         -> table_cell / figure / claim / manuscript_section / rebuttal_item
 * - 反向：从论文主表的任意一个数字追溯到聚合脚本、所有参与计算的 Run ID、数据划分、环境快照与 Git 提交
 * - 影响传播：数据划分变更 -> 自动标记所有受影响实验、表格、图表与论断为 stale（待复核）
 */
export class EvidenceGraph {
  constructor(db) {
    this.db = db;
  }

  addLink({
    projectId,
    sourceType,
    sourceId,
    sourceLabel = '',
    targetType,
    targetId,
    targetLabel = '',
    relation = 'supports',
    evidenceOrigin = 'internal_experiment',
    quoteOrMetric = '',
    verifiedStatus = 'verified'
  }) {
    const id = newId('ev');
    const now = nowIso();
    this.db.db.prepare(`
      INSERT INTO evidence_links (
        id, project_id, source_type, source_id, source_label,
        target_type, target_id, target_label, relation,
        evidence_origin, quote_or_metric, verified_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, projectId, sourceType, sourceId, sourceLabel,
      targetType, targetId, targetLabel, relation,
      evidenceOrigin, quoteOrMetric, verifiedStatus, now
    );
    return this.db.db.prepare('SELECT * FROM evidence_links WHERE id = ?').get(id);
  }

  /**
   * 登记尚缺少依据的自动生成论断（必须保持 needs_evidence 状态，绝不伪装为已证实）
   */
  registerUnverifiedClaim({ projectId, claimId, claimLabel, note = '待补充实验或文献依据' }) {
    return this.addLink({
      projectId,
      sourceType: 'unverified_placeholder',
      sourceId: 'none',
      sourceLabel: '暂无依据',
      targetType: 'claim',
      targetId: claimId,
      targetLabel: claimLabel,
      relation: 'requires_evidence',
      evidenceOrigin: 'unverified',
      quoteOrMetric: note,
      verifiedStatus: 'needs_evidence'
    });
  }

  listProjectLinks(projectId) {
    return this.db.db.prepare(
      'SELECT * FROM evidence_links WHERE project_id = ? ORDER BY created_at DESC'
    ).all(projectId);
  }

  /**
   * 反向追溯（多对一 & 递归）：给定论文中的某个表格单元格、图表或主张，
   * 向上找出全部关联的聚合脚本、原始实验 Run、数据划分、Git Commit 与外部文献。
   */
  traceBackward(projectId, targetId) {
    const allLinks = this.listProjectLinks(projectId);
    const visited = new Set([targetId]);
    const queue = [targetId];
    const chainLinks = [];
    const runIds = new Set();

    while (queue.length > 0) {
      const curr = queue.shift();
      const incoming = allLinks.filter((l) => l.target_id === curr);
      for (const link of incoming) {
        chainLinks.push(link);
        if (link.source_type === 'experiment_run') runIds.add(link.source_id);
        if (!visited.has(link.source_id)) {
          visited.add(link.source_id);
          queue.push(link.source_id);
        }
      }
    }

    const runs = [];
    for (const rid of runIds) {
      const r = this.db.db.prepare('SELECT * FROM runs WHERE id = ?').get(rid);
      if (r) {
        runs.push({
          id: r.id,
          stageKey: r.stage_key,
          gitCommit: r.git_commit,
          dataVersion: r.data_version,
          seed: r.seed,
          commandSummary: r.command_summary,
          envSnapshot: JSON.parse(r.env_snapshot_json || '{}'),
          outputs: JSON.parse(r.outputs_json || '[]')
        });
      }
    }

    return {
      targetId,
      links: chainLinks,
      contributingRuns: runs,
      externalLiterature: chainLinks.filter((l) => l.evidence_origin === 'external_literature'),
      unverifiedCount: chainLinks.filter((l) => l.verified_status === 'needs_evidence').length,
      staleCount: chainLinks.filter((l) => l.verified_status === 'stale').length
    };
  }

  /**
   * 正向影响分析（一对多 & 递归）：给定某次数据划分或实验修订，
   * 找出所有依赖它的下游表格、图表、论文主张与返修条目，并可将其标记为 stale（待复核）。
   */
  traceForwardImpact(projectId, sourceId, { markStale = false } = {}) {
    const allLinks = this.listProjectLinks(projectId);
    const visited = new Set([sourceId]);
    const queue = [sourceId];
    const impactedLinks = [];
    const impactedTargets = [];

    while (queue.length > 0) {
      const curr = queue.shift();
      const outgoing = allLinks.filter((l) => l.source_id === curr);
      for (const link of outgoing) {
        impactedLinks.push(link);
        if (!visited.has(link.target_id)) {
          visited.add(link.target_id);
          queue.push(link.target_id);
          impactedTargets.push({
            targetType: link.target_type,
            targetId: link.target_id,
            targetLabel: link.target_label
          });
        }
      }
    }

    if (markStale && impactedLinks.length > 0) {
      const stmt = this.db.db.prepare(`UPDATE evidence_links SET verified_status = 'stale' WHERE id = ?`);
      for (const l of impactedLinks) stmt.run(l.id);
    }

    return {
      sourceId,
      markedStale: markStale,
      impactedTargets,
      impactedLinkCount: impactedLinks.length
    };
  }
}
