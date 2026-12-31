import crypto from 'node:crypto';
import { newId, nowIso } from '../db.mjs';

/**
 * 用量统计与个人科研主页模块：
 * - 跨端通过 event_dedup_key 严格去重，同一运行只统计一次
 * - 缺失 Token 保持 null（未知），绝不以 0 代替
 * - 演示/离线测试用量（is_demo=1）默认不混入个人真实统计
 * - 个人科研主页默认私有，支持字段级分享预览与随时撤销
 */
export class AnalyticsAndProfile {
  constructor(db) {
    this.db = db;
  }

  recordUsageEvent(event) {
    const id = newId('use');
    const dedupKey = event.eventDedupKey || `${event.runId || id}:${event.eventKind || 'model_run'}`;
    try {
      this.db.db.prepare(`
        INSERT INTO usage_events (
          id, event_dedup_key, project_id, stage_key, run_id, provider_id,
          channel_type, model_id, reasoning_effort, input_tokens, output_tokens,
          cached_tokens, reasoning_tokens, cost_usd, usage_source, duration_ms,
          event_kind, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        dedupKey,
        event.projectId || '',
        event.stageKey || '',
        event.runId || '',
        event.providerId || '',
        event.channelType || 'unknown',
        event.modelId || '',
        event.reasoningEffort || '',
        event.inputTokens ?? null,
        event.outputTokens ?? null,
        event.cachedTokens ?? null,
        event.reasoningTokens ?? null,
        event.costUsd ?? null,
        event.usageSource || 'unknown',
        event.durationMs || 0,
        event.eventKind || 'model_run',
        event.isDemo ? 1 : 0,
        event.createdAt || nowIso()
      );
      return { recorded: true, dedupKey };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return { recorded: false, deduplicated: true, dedupKey };
      }
      throw err;
    }
  }

  getDashboard({ projectId = '', includeDemo = false, sinceDays = 365 } = {}) {
    let sql = 'SELECT * FROM usage_events WHERE 1=1';
    const params = [];
    if (!includeDemo) sql += ' AND is_demo = 0';
    if (projectId) { sql += ' AND project_id = ?'; params.push(projectId); }
    const cutoff = new Date(Date.now() - sinceDays * 86400000).toISOString();
    sql += ' AND created_at >= ? ORDER BY created_at ASC';
    params.push(cutoff);

    const events = this.db.db.prepare(sql).all(...params);

    let knownInputTokens = 0;
    let knownOutputTokens = 0;
    let knownCachedTokens = 0;
    let knownReasoningTokens = 0;
    let unknownTokenEventCount = 0;
    let knownCostUsd = 0;
    let longestDurationMs = 0;

    const byChannel = {};
    const byProvider = {};
    const byModel = {};
    const byDay = {};

    for (const ev of events) {
      if (ev.event_kind === 'model_run' && (ev.input_tokens === null || ev.output_tokens === null)) {
        unknownTokenEventCount += 1;
      }
      if (ev.event_kind === 'model_run') {
        knownInputTokens += ev.input_tokens || 0;
        knownOutputTokens += ev.output_tokens || 0;
        knownCachedTokens += ev.cached_tokens || 0;
        knownReasoningTokens += ev.reasoning_tokens || 0;
      }
      if (ev.cost_usd !== null) knownCostUsd += ev.cost_usd;
      if ((ev.duration_ms || 0) > longestDurationMs) longestDurationMs = ev.duration_ms;

      byChannel[ev.channel_type] = (byChannel[ev.channel_type] || 0) + 1;
      if (ev.provider_id) byProvider[ev.provider_id] = (byProvider[ev.provider_id] || 0) + 1;
      if (ev.model_id) byModel[ev.model_id] = (byModel[ev.model_id] || 0) + 1;

      const day = ev.created_at.slice(0, 10);
      if (!byDay[day]) {
        byDay[day] = { date: day, modelRuns: 0, researchActions: 0, knownTokens: 0, runIds: [] };
      }
      if (ev.event_kind === 'model_run') byDay[day].modelRuns += 1;
      else byDay[day].researchActions += 1;
      byDay[day].knownTokens += (ev.input_tokens || 0) + (ev.output_tokens || 0);
      if (ev.run_id && !byDay[day].runIds.includes(ev.run_id)) byDay[day].runIds.push(ev.run_id);
    }

    const activeDays = Object.keys(byDay).sort();
    let longestStreak = 0;
    let currentStreak = 0;
    for (let i = 0; i < activeDays.length; i++) {
      if (i === 0) currentStreak = 1;
      else {
        const diffDays = Math.round((new Date(activeDays[i]) - new Date(activeDays[i - 1])) / 86400000);
        currentStreak = diffDays === 1 ? currentStreak + 1 : 1;
      }
      if (currentStreak > longestStreak) longestStreak = currentStreak;
    }

    if (activeDays.length && Date.parse(new Date().toISOString().slice(0,10)) - Date.parse(activeDays.at(-1)) > 86400000) currentStreak = 0;

    const peakDay = Object.values(byDay).sort((a, b) => (b.modelRuns + b.researchActions) - (a.modelRuns + a.researchActions))[0] || null;

    return {
      scope: { projectId: projectId || 'all', includeDemo, sinceDays },
      note: '统计口径说明：个人账号总额度与本工作台已知用量分开；未知 Token 保持未知而不以 0 填补。',
      summary: {
        totalEvents: events.length,
        knownTotalTokens: knownInputTokens + knownOutputTokens,
        knownInputTokens,
        knownOutputTokens,
        knownCachedTokens,
        knownReasoningTokens,
        unknownTokenEventCount,
        knownCostUsd: Number(knownCostUsd.toFixed(6)),
        longestDurationMs,
        currentStreakDays: currentStreak,
        longestStreakDays: longestStreak,
        peakDay
      },
      breakdowns: {
        basis: 'call_count',
        byChannel,
        byProvider,
        byModel
      },
      heatmap: Object.values(byDay)
    };
  }

  getDayDetails(dateStr) {
    const runs = this.db.db.prepare(
      `SELECT id, project_id, stage_key, status, model_id, channel_type, started_at FROM runs WHERE started_at LIKE ? ORDER BY started_at DESC`
    ).all(`${dateStr}%`);
    const approvals = this.db.db.prepare(
      `SELECT id, project_id, stage_key, candidate_id, action, rationale, created_at FROM approvals WHERE created_at LIKE ? ORDER BY created_at DESC`
    ).all(`${dateStr}%`);
    return { date: dateStr, runs, approvals };
  }

  getProfile() {
    const row = this.db.db.prepare('SELECT * FROM profile_settings WHERE id = ?').get('default');
    return {
      ...row,
      researchAreas: JSON.parse(row.research_areas_json || '[]'),
      showcases: JSON.parse(row.showcases_json || '[]'),
      shareFields: JSON.parse(row.share_fields_json || '[]'),
      shareEnabled: Boolean(row.share_enabled)
    };
  }

  updateProfile(patch) {
    const curr = this.getProfile();
    this.db.db.prepare(`
      UPDATE profile_settings
      SET nickname = ?, avatar_url = ?, research_areas_json = ?, github_handle = ?,
          bio = ?, showcases_json = ?, share_fields_json = ?, updated_at = ?
      WHERE id = 'default'
    `).run(
      patch.nickname ?? curr.nickname,
      patch.avatar_url ?? curr.avatar_url,
      patch.researchAreas ? JSON.stringify(patch.researchAreas) : curr.research_areas_json,
      patch.github_handle ?? curr.github_handle,
      patch.bio ?? curr.bio,
      patch.showcases ? JSON.stringify(patch.showcases) : curr.showcases_json,
      patch.shareFields ? JSON.stringify(patch.shareFields) : curr.share_fields_json,
      nowIso()
    );
    return this.getProfile();
  }

  setShareState({ enabled, fields }) {
    const curr = this.getProfile();
    const token = enabled ? (curr.share_token || crypto.randomBytes(12).toString('hex')) : '';
    this.db.db.prepare(`
      UPDATE profile_settings
      SET share_enabled = ?, share_token = ?, share_fields_json = ?, updated_at = ?
      WHERE id = 'default'
    `).run(
      enabled ? 1 : 0,
      token,
      fields ? JSON.stringify(fields) : curr.share_fields_json,
      nowIso()
    );
    return this.getProfile();
  }

  /**
   * 构造对外公开分享视图：严格按 shareFields 白名单裁剪，绝不暴露私有项目、原始数据、未发表稿件或费用。
   */
  getPublicSharedView(token) {
    const profile = this.getProfile();
    if (!profile.shareEnabled || !token || profile.share_token !== token) {
      return null;
    }
    const allowed = new Set(profile.shareFields);
    const out = { shared: true, privacyGuarantee: '已过滤所有私有项目、原始数据、未发表稿件与费用明细' };
    if (allowed.has('nickname')) out.nickname = profile.nickname;
    if (allowed.has('avatar_url')) out.avatar_url = profile.avatar_url;
    if (allowed.has('bio')) out.bio = profile.bio;
    if (allowed.has('github_handle')) out.github_handle = profile.github_handle;
    if (allowed.has('research_areas')) out.researchAreas = profile.researchAreas;
    if (allowed.has('showcases')) out.showcases = profile.showcases.filter((s) => s.public !== false);
    if (allowed.has('activity_heatmap')) {
      const dash = this.getDashboard({ includeDemo: false });
      out.activityHeatmap = dash.heatmap.map((d) => ({ date: d.date, count: d.modelRuns + d.researchActions }));
    }
    return out;
  }
}
