import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function newId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export class WorkbenchDB {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        direction TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('local', 'cross_device')),
        workspace_path TEXT NOT NULL,
        git_repo_path TEXT NOT NULL,
        github_repo TEXT DEFAULT '',
        github_branch TEXT DEFAULT 'main',
        auto_push_github INTEGER NOT NULL DEFAULT 0,
        active_server_id TEXT DEFAULT '',
        default_provider_id TEXT DEFAULT '',
        default_model_id TEXT DEFAULT '',
        default_reasoning_effort TEXT DEFAULT '',
        storage_policy_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_paths (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS stage_states (
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        stage_order INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        approved_candidate_id TEXT DEFAULT '',
        approved_version_num INTEGER NOT NULL DEFAULT 0,
        latest_candidate_id TEXT DEFAULT '',
        stale_reason TEXT DEFAULT '',
        stale_from_stage TEXT DEFAULT '',
        selected_provider_id TEXT DEFAULT '',
        selected_model_id TEXT DEFAULT '',
        selected_reasoning_effort TEXT DEFAULT '',
        selected_tools_json TEXT NOT NULL DEFAULT '[]',
        execution_location TEXT NOT NULL DEFAULT 'local_mac',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, stage_key),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS materials (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
        content TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS turn_inputs (
        run_id TEXT PRIMARY KEY REFERENCES runs(id), instruction TEXT NOT NULL,
        material_ids TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        parent_run_id TEXT DEFAULT '',
        status TEXT NOT NULL,
        cancel_state TEXT NOT NULL DEFAULT 'none',
        executor_host TEXT NOT NULL DEFAULT 'local_mac',
        agent_host TEXT NOT NULL DEFAULT 'local_mac',
        provider_id TEXT DEFAULT '',
        model_id TEXT DEFAULT '',
        channel_type TEXT NOT NULL DEFAULT 'unknown',
        tools_json TEXT NOT NULL DEFAULT '[]',
        prompt_versions_json TEXT NOT NULL DEFAULT '{}',
        command_summary TEXT DEFAULT '',
        git_commit TEXT DEFAULT '',
        data_version TEXT DEFAULT '',
        env_snapshot_json TEXT NOT NULL DEFAULT '{}',
        seed INTEGER,
        remote_job_id TEXT DEFAULT '',
        remote_server_id TEXT DEFAULT '',
        log_path TEXT DEFAULT '',
        outputs_json TEXT NOT NULL DEFAULT '[]',
        token_usage_json TEXT NOT NULL DEFAULT '{}',
        cost_usd REAL,
        usage_source TEXT NOT NULL DEFAULT 'unknown',
        error_message TEXT DEFAULT '',
        started_at TEXT NOT NULL,
        finished_at TEXT DEFAULT '',
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS candidates (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        run_id TEXT NOT NULL,
        version_num INTEGER NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        tool_label TEXT DEFAULT '',
        handoff_md_path TEXT NOT NULL,
        manifest_path TEXT NOT NULL,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        diff_summary TEXT DEFAULT '',
        parent_candidate_id TEXT DEFAULT '',
        git_commit TEXT DEFAULT '',
        is_approved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        candidate_id TEXT NOT NULL,
        candidate_version_num INTEGER NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('approve_only', 'approve_and_next')),
        rationale TEXT NOT NULL DEFAULT '',
        feedback TEXT NOT NULL DEFAULT '',
        constraints_json TEXT NOT NULL DEFAULT '[]',
        parent_version_id TEXT DEFAULT '',
        device_id TEXT NOT NULL DEFAULT 'mac',
        idempotency_key TEXT NOT NULL UNIQUE,
        next_run_id TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_approvals_single_successor
        ON approvals(project_id, stage_key, candidate_id, action);

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        vendor TEXT NOT NULL,
        channel_type TEXT NOT NULL CHECK(channel_type IN ('subscription', 'api_key', 'offline_test')),
        host_scope TEXT NOT NULL DEFAULT 'any' CHECK(host_scope IN ('mac_only', 'server', 'any')),
        base_url TEXT DEFAULT '',
        credential_ref TEXT DEFAULT '',
        models_json TEXT NOT NULL DEFAULT '[]',
        quota_json TEXT NOT NULL DEFAULT '{}',
        compatibility_note TEXT DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'untested',
        last_tested_at TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        ssh_alias TEXT DEFAULT '',
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 22,
        username TEXT NOT NULL DEFAULT '',
        key_ref TEXT DEFAULT '',
        remote_dir TEXT NOT NULL DEFAULT '~/research-workbench',
        service_port INTEGER NOT NULL DEFAULT 18920,
        service_url TEXT DEFAULT '',
        tunnel_local_port INTEGER DEFAULT 18921,
        tunnel_pid INTEGER DEFAULT 0,
        tunnel_status TEXT NOT NULL DEFAULT 'stopped',
        host_key_fingerprint TEXT DEFAULT '',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        is_active INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'untested',
        last_checked_at TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS extensions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('mcp', 'skill', 'plugin_cli')),
        scope TEXT NOT NULL CHECK(scope IN ('builtin', 'personal', 'project')),
        project_id TEXT DEFAULT '',
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        pinned_version TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_uri TEXT DEFAULT '',
        host_compat_json TEXT NOT NULL DEFAULT '[]',
        run_location TEXT NOT NULL DEFAULT 'local_mac',
        supported_stages_json TEXT NOT NULL DEFAULT '[]',
        config_json TEXT NOT NULL DEFAULT '{}',
        permissions_json TEXT NOT NULL DEFAULT '{}',
        status_level TEXT NOT NULL DEFAULT 'configured_untested',
        enabled INTEGER NOT NULL DEFAULT 1,
        uninstalled INTEGER NOT NULL DEFAULT 0,
        last_tested_at TEXT DEFAULT '',
        test_result_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS evidence_links (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_label TEXT NOT NULL DEFAULT '',
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_label TEXT NOT NULL DEFAULT '',
        relation TEXT NOT NULL DEFAULT 'supports',
        evidence_origin TEXT NOT NULL DEFAULT 'internal_experiment' CHECK(evidence_origin IN ('external_literature', 'internal_experiment', 'unverified')),
        quote_or_metric TEXT DEFAULT '',
        verified_status TEXT NOT NULL DEFAULT 'verified' CHECK(verified_status IN ('verified', 'needs_evidence', 'stale')),
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS external_ai_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        candidate_id TEXT DEFAULT '',
        intent TEXT NOT NULL,
        target_service TEXT NOT NULL,
        included_files_json TEXT NOT NULL DEFAULT '[]',
        prompt_text TEXT NOT NULL,
        response_text TEXT DEFAULT '',
        capture_method TEXT DEFAULT 'paste',
        adopted_items_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS file_locations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        storage_tier TEXT NOT NULL DEFAULT 'local_mac',
        sync_status TEXT NOT NULL DEFAULT 'synced',
        sha256 TEXT DEFAULT '',
        size_bytes INTEGER DEFAULT 0,
        accessible_from_web INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, rel_path),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS model_rate_headers (
        provider_id TEXT NOT NULL, model_id TEXT NOT NULL, observed_at TEXT NOT NULL, windows_json TEXT NOT NULL,
        PRIMARY KEY(provider_id,model_id)
      );
      CREATE TABLE IF NOT EXISTS usage_events (
        id TEXT PRIMARY KEY,
        event_dedup_key TEXT NOT NULL UNIQUE,
        project_id TEXT DEFAULT '',
        stage_key TEXT DEFAULT '',
        run_id TEXT DEFAULT '',
        provider_id TEXT DEFAULT '',
        channel_type TEXT NOT NULL DEFAULT 'unknown',
        model_id TEXT DEFAULT '',
        reasoning_effort TEXT DEFAULT '',
        input_tokens INTEGER,
        output_tokens INTEGER,
        cached_tokens INTEGER,
        reasoning_tokens INTEGER,
        cost_usd REAL,
        usage_source TEXT NOT NULL DEFAULT 'unknown',
        duration_ms INTEGER DEFAULT 0,
        event_kind TEXT NOT NULL DEFAULT 'model_run',
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS usage_real_by_date ON usage_events(created_at) WHERE is_demo=0;

      CREATE TABLE IF NOT EXISTS workbench_preferences(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profile_settings (
        id TEXT PRIMARY KEY,
        nickname TEXT NOT NULL DEFAULT '科研工作者',
        avatar_url TEXT DEFAULT '',
        research_areas_json TEXT NOT NULL DEFAULT '["机器学习","计算机系统"]',
        github_handle TEXT DEFAULT '',
        bio TEXT DEFAULT '专注可复现、可追溯的计算机科学研究。',
        showcases_json TEXT NOT NULL DEFAULT '[]',
        share_token TEXT DEFAULT '',
        share_fields_json TEXT NOT NULL DEFAULT '["nickname","research_areas","activity_heatmap","showcases"]',
        share_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        stage_key TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
    `);

    const existingProfile = this.db.prepare('SELECT id FROM profile_settings WHERE id = ?').get('default');
    if (!existingProfile) {
      this.db.prepare(`
        INSERT INTO profile_settings (id, nickname, research_areas_json, bio, updated_at)
        VALUES ('default', '科研工作者', '[]', '', ?)
      `).run(nowIso());
    }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * 服务重启后核实已有运行中作业：绝不自动重跑或重复扣费。
   * 将非终态但无活跃远端进程确认的作业标记为 disconnected，等待人工或远端核验。
   */
  reconcileRunsOnStartup() {
    const activeRuns = this.db.prepare(
      `SELECT id, status, remote_job_id, executor_host FROM runs WHERE status IN ('running', 'queued')`
    ).all();
    const reconciled = [];
    for (const run of activeRuns) {
      const nextStatus = run.remote_job_id ? 'disconnected' : 'failed';
      const note = run.remote_job_id
        ? '服务重启：已保留远端作业标识，待核实远端进程状态后再决定恢复（未自动重跑）'
        : '服务重启：本机子进程已中断，已安全停止且未自动重试';
      this.db.prepare(
        `UPDATE runs SET status = ?, error_message = ? WHERE id = ?`
      ).run(nextStatus, note, run.id);
      reconciled.push({ id: run.id, previous: run.status, current: nextStatus, remote_job_id: run.remote_job_id });
    }
    return reconciled;
  }
}
