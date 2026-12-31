import {skillStages} from '../workflow/stage-actions.mjs';
import { describeExtension } from './presentation.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { newId, nowIso } from '../db.mjs';
import { callMcpStdio, callMcpStreamableHttp } from '../executors/mcp-client.mjs';
import { POPULAR_SKILL_CATALOG, parseSkillMd } from './popular-skills.mjs';

const execFileAsync = promisify(execFile);

/**
 * 扩展中心（Extension Center）：
 * - 区分内置（builtin）、个人（personal）、项目（project）三层作用域
 * - 支持 MCP（stdio & Streamable HTTP）、Skill（SKILL.md 本地/Git 导入）、插件/脚本/CLI
 * - 支持预览清单与安装分离、版本固定、回滚、卸载保留历史引用、跨端可用性真实标注
 * - 强制安全边界：扩展不能自行批准阶段、对外发布或改变计费渠道
 */
export class ExtensionRegistry {
  constructor(db, builtinSkillsDir) {
    this.db = db;
    this.builtinSkillsDir = builtinSkillsDir;
    this.seedBuiltinExtensions();
  }

  curated() {
    const file=path.join(this.builtinSkillsDir,'catalog.json');
    if(!fs.existsSync(file))return [];
    return JSON.parse(fs.readFileSync(file,'utf8')).map(s=>({...s,installed:!!this.db.db.prepare('SELECT id FROM extensions WHERE (name=? OR id=?) AND uninstalled=0 AND enabled=1').get(s.name,'ext_skill_'+s.slug)}));
  }
  installCurated(slug){
    const item=this.curated().find(s=>s.slug===slug);
    if(!item)throw Error('技能不存在');
    if(!item.installed)this.installExtension({name:item.name,kind:'skill',scope:'personal',source_type:'local_dir',source_uri:path.join(this.builtinSkillsDir,item.auto?'':'catalog',slug),supported_stages:item.stages,config:{description:item.summary}});
    return {ok:true};
  }
  seedBuiltinExtensions() {
    const now = nowIso();

    // 1. 扫描内置 SKILL.md 目录
    if (this.builtinSkillsDir && fs.existsSync(this.builtinSkillsDir)) {
      for (const entry of fs.readdirSync(this.builtinSkillsDir)) {
        const skillFile = path.join(this.builtinSkillsDir, entry, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;
        try {
          const parsed = parseSkillMd(skillFile);
          this.db.db.prepare(`
            INSERT OR IGNORE INTO extensions (
              id, kind, scope, project_id, name, version, pinned_version, source_type, source_uri,
              host_compat_json, run_location, supported_stages_json, config_json, permissions_json,
              status_level, enabled, uninstalled, last_tested_at, test_result_json, created_at
            ) VALUES (?, 'skill', 'builtin', '', ?, ?, ?, 'local_dir', ?, ?, 'any', ?, ?, ?, 'callable', 1, 0, ?, '{}', ?)
          `).run(
            `ext_skill_${parsed.name}`,
            parsed.name,
            parsed.version,
            parsed.version,
            path.dirname(skillFile),
            JSON.stringify(parsed.compatibility.split(',').map((s) => s.trim())),
            JSON.stringify(['01_topic', '02_lit_search', '03_lit_read', '04_innovation', '05_experiment', '06_verify', '07_synthesize', '08_writing', '09_submission']),
            JSON.stringify({ description: parsed.description, instructions: parsed.instructions, skillMdPath: skillFile, bundledDirs: parsed.bundledDirs }),
            JSON.stringify({ outboundData: '仅注入当前阶段提示词上下文', canApproveStage: false, canPublishExternal: false, canChangeBilling: false }),
            now,
            now
          );
        } catch {
          // skip malformed
        }
      }
    }

    // 2. 预置核心工具卡片（按真实可达程度标注：可直接调用 / 需配置 / 文件交接 / 网页入口）
    const builtinTools = [
      {
        id: 'ext_tool_dblp_arxiv',
        kind: 'plugin_cli',
        name: 'DBLP + arXiv 学术检索器',
        version: '1.0.0',
        run_location: 'any',
        stages: ['01_topic', '02_lit_search'],
        status_level: 'callable',
        config: { entry: 'builtin:academic-search', description: '调用 DBLP 与 arXiv 公开接口，支持 BibTeX/RIS 导入去重。' }
      },
      {
        id: 'ext_tool_zotero_bridge',
        kind: 'plugin_cli',
        name: 'Zotero / BibTeX / RIS 文献桥接',
        version: '1.0.0',
        run_location: 'any',
        stages: ['02_lit_search', '03_lit_read', '08_writing'],
        status_level: 'file_handoff',
        config: { entry: 'builtin:bibtex-ris', description: '导入 Zotero/Scholar/ResearchRabbit 导出的 BibTeX/RIS 文件并去重整理。' }
      },
      {
        id: 'ext_tool_google_scholar_web',
        kind: 'plugin_cli',
        name: 'Google Scholar / ResearchRabbit / Elicit（网页协作）',
        version: '1.0.0',
        run_location: 'web_external',
        stages: ['02_lit_search', '03_lit_read'],
        status_level: 'web_entry',
        config: { urls: ['https://scholar.google.com', 'https://www.researchrabbit.ai', 'https://elicit.com'], description: '网页检索后导出 BibTeX/RIS 交由工作台自动去重与入库。' }
      },
      {
        id: 'ext_tool_rd_agent',
        kind: 'plugin_cli',
        name: 'Microsoft RD-Agent（可选实验自动化宿主）',
        version: 'external',
        run_location: 'remote_server',
        stages: ['05_experiment', '06_verify'],
        status_level: 'needs_config',
        config: { repo: 'https://github.com/microsoft/RD-Agent', requirement: '需独立 Python + Docker + API Key 环境' }
      },
      {
        id: 'ext_tool_autoresearchclaw',
        kind: 'plugin_cli',
        name: 'AutoResearchClaw（独立探索与质疑）',
        version: 'external',
        run_location: 'any',
        stages: ['01_topic', '04_innovation'],
        status_level: 'needs_config',
        config: { repo: 'https://github.com/aiming-lab/AutoResearchClaw', requirement: '需配置对应宿主 CLI 与兼容 API' }
      },
      {
        id: 'ext_tool_overleaf_handoff',
        kind: 'plugin_cli',
        name: 'Overleaf 交接包导出',
        version: '1.0.0',
        run_location: 'any',
        stages: ['08_writing', '09_submission'],
        status_level: 'file_handoff',
        config: { entry: 'builtin:overleaf-export', description: '生成包含 main.tex、references.bib 与图表的标准交接目录，支持 Git/ZIP 导入 Overleaf。' }
      }
    ];

    for (const t of builtinTools) {
      this.db.db.prepare(`
        INSERT OR IGNORE INTO extensions (
          id, kind, scope, project_id, name, version, pinned_version, source_type, source_uri,
          host_compat_json, run_location, supported_stages_json, config_json, permissions_json,
          status_level, enabled, uninstalled, last_tested_at, test_result_json, created_at
        ) VALUES (?, ?, 'builtin', '', ?, ?, ?, 'builtin', '', '["codex","workbench"]', ?, ?, ?, ?, ?, 1, 0, ?, '{}', ?)
      `).run(
        t.id,
        t.kind,
        t.name,
        t.version,
        t.version,
        t.run_location,
        JSON.stringify(t.stages),
        JSON.stringify(t.config),
        JSON.stringify({ outboundData: '按所选阶段输入决定', canApproveStage: false, canPublishExternal: false, canChangeBilling: false }),
        t.status_level,
        now,
        now
      );
    }
  }

  listPopularCatalog() {
    return POPULAR_SKILL_CATALOG;
  }

  listExtensions({ scope, kind, projectId, includeUninstalled = false, viewerMachine = 'local_mac', macOnline = true } = {}) {
    let sql = 'SELECT * FROM extensions WHERE 1=1';
    const params = [];
    if (!includeUninstalled) sql += ' AND uninstalled = 0';
    if (scope) { sql += ' AND scope = ?'; params.push(scope); }
    if (kind) { sql += ' AND kind = ?'; params.push(kind); }
    if (projectId) { sql += ` AND (project_id = '' OR project_id = ?)`; params.push(projectId); }
    sql += ' ORDER BY scope ASC, created_at DESC';

    const rows = this.db.db.prepare(sql).all(...params);
    return rows.map((r) => {
      const item = {
        ...r,
        enabled: Boolean(r.enabled),
        uninstalled: Boolean(r.uninstalled),
        hostCompat: JSON.parse(r.host_compat_json || '[]'),
        supportedStages: skillStages[r.id] ?? JSON.parse(r.supported_stages_json || '[]'),
        config: JSON.parse(r.config_json || '{}'),
        permissions: JSON.parse(r.permissions_json || '{}'),
        testResult: JSON.parse(r.test_result_json || '{}')
      };
      // 跨端可见性真实标注：若扩展仅安装在离线 Mac 上，Web 端必须标明原因
      if (viewerMachine === 'web' && item.run_location === 'local_mac' && !macOnline) {
        item.effectiveStatus = 'unavailable';
        item.unavailableReason = '该工具仅安装在 Mac 本机，当前 Mac 离线，Web 端无法直接调用。';
      } else {
        item.effectiveStatus = item.status_level;
        item.unavailableReason = '';
      }
      return { ...item, ...describeExtension(item) };
    });
  }

  getExtension(id) {
    const r = this.db.db.prepare('SELECT * FROM extensions WHERE id = ?').get(id);
    if (!r) return null;
    return {
      ...r,
      enabled: Boolean(r.enabled),
      uninstalled: Boolean(r.uninstalled),
      hostCompat: JSON.parse(r.host_compat_json || '[]'),
      supportedStages: skillStages[r.id] ?? JSON.parse(r.supported_stages_json || '[]'),
      config: JSON.parse(r.config_json || '{}'),
      permissions: JSON.parse(r.permissions_json || '{}'),
      testResult: JSON.parse(r.test_result_json || '{}')
    };
  }

  /**
   * 预览导入清单（与实际安装分离，提前展示权限、需传出材料和版本）
   */
  previewExtension(input) {
    if (input.kind === 'skill' && input.source_type === 'local_dir' && input.source_uri) {
      const skillMd = path.join(input.source_uri, 'SKILL.md');
      const parsed = parseSkillMd(skillMd);
      return {
        previewOk: true,
        kind: 'skill',
        name: parsed.name,
        version: parsed.version,
        description: parsed.description,
        hostCompat: parsed.compatibility.split(',').map((s) => s.trim()),
        bundledDirs: parsed.bundledDirs,
        permissions: {
          outboundData: '仅在用户显式启用该 Skill 的阶段注入指令',
          canApproveStage: false,
          canPublishExternal: false,
          canChangeBilling: false
        }
      };
    }
    return {
      previewOk: true,
      kind: input.kind,
      name: input.name,
      version: input.version || '1.0.0',
      runLocation: input.run_location || 'local_mac',
      permissions: {
        outboundData: input.kind === 'mcp' ? '按选定开放工具的参数向目标 MCP 服务传出' : '在指定执行节点本地运行',
        canApproveStage: false,
        canPublishExternal: false,
        canChangeBilling: false
      }
    };
  }

  installExtension(input) {
    const id = newId(`ext_${input.kind}`);
    const now = nowIso();
    let name = input.name;
    let version = input.version || '1.0.0';
    let config = { ...(input.config || {}) };
    let hostCompat = input.host_compat || ['workbench', 'codex'];

    if (input.kind === 'skill' && input.source_type === 'local_dir' && input.source_uri) {
      const skillMd = path.join(input.source_uri, 'SKILL.md');
      const parsed = parseSkillMd(skillMd);
      name = name || parsed.name;
      version = input.pinned_version || parsed.version;
      config = {
        ...config,
        description: config.description?.trim() || parsed.description,
        skillMdPath: skillMd,
        instructions: parsed.instructions,
        bundledDirs: parsed.bundledDirs
      };
      hostCompat = parsed.compatibility.split(',').map((s) => s.trim());
    }

    const pinnedVersion = input.pinned_version || version;
    const permissions = {
      outboundData: input.permissions?.outboundData || '仅接收当前阶段显式传入的输入材料',
      canApproveStage: false,
      canPublishExternal: false,
      canChangeBilling: false
    };

    this.db.db.prepare(`
      INSERT INTO extensions (
        id, kind, scope, project_id, name, version, pinned_version, source_type, source_uri,
        host_compat_json, run_location, supported_stages_json, config_json, permissions_json,
        status_level, enabled, uninstalled, last_tested_at, test_result_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'configured_untested', 1, 0, '', '{}', ?)
    `).run(
      id,
      input.kind,
      input.scope || 'personal',
      input.project_id || '',
      name,
      version,
      pinnedVersion,
      input.source_type || 'manual',
      input.source_uri || '',
      JSON.stringify(hostCompat),
      input.run_location || 'local_mac',
      JSON.stringify(input.supported_stages || ['05_experiment', '06_verify', '07_synthesize']),
      JSON.stringify(config),
      JSON.stringify(permissions),
      now
    );

    return this.getExtension(id);
  }

  /**
   * 固定版本 / 回滚版本
   */
  pinVersion(id, targetVersion) {
    this.db.db.prepare(`UPDATE extensions SET pinned_version = ? WHERE id = ?`).run(targetVersion, id);
    return this.getExtension(id);
  }

  /**
   * 软卸载：保留历史版本引用和既有成果，不再作为当前可选扩展展示
   */
  uninstallExtension(id) {
    this.db.db.prepare(`UPDATE extensions SET uninstalled = 1, enabled = 0 WHERE id = ?`).run(id);
    return { uninstalled: true, historyPreserved: true, id };
  }

  /**
   * 真实测试并调用扩展（MCP 握手+发现+调用 / Skill 校验 / 插件 CLI 真实执行）
   */
  async testOrInvokeExtension(id, { action = 'discover', toolName = '', toolArgs = {}, cliArgs = [], cwd } = {}) {
    const ext = this.getExtension(id);
    if (!ext || !ext.enabled || ext.uninstalled) throw new Error(`未找到可用扩展: ${id}`);
    const now = nowIso();

    if (ext.kind === 'mcp') {
      const transport = ext.config.transport || 'stdio';
      const result = transport === 'streamable_http'
        ? await callMcpStreamableHttp({
            url: ext.config.url,
            headers: ext.config.headers || {},
            action,
            toolName,
            toolArgs
          })
        : await callMcpStdio({
            command: ext.config.command,
            args: ext.config.args || [],
            env: ext.config.env || {},
            action,
            toolName,
            toolArgs
          });

      this.db.db.prepare(`
        UPDATE extensions SET status_level = 'callable', last_tested_at = ?, test_result_json = ? WHERE id = ?
      `).run(now, JSON.stringify({ ok: true, toolCount: result.tools.length, serverInfo: result.serverInfo }), id);
      return result;
    }

    if (ext.kind === 'skill') {
      const skillPath = ext.config.skillMdPath;
      if (!skillPath || !fs.existsSync(skillPath)) {
        throw new Error(`Skill 文件不存在: ${skillPath}`);
      }
      const parsed = parseSkillMd(skillPath);
      this.db.db.prepare(`
        UPDATE extensions SET status_level = 'callable', last_tested_at = ?, test_result_json = ? WHERE id = ?
      `).run(now, JSON.stringify({ ok: true, name: parsed.name, pinnedVersion: ext.pinned_version }), id);
      return { ok: true, skill: parsed, pinnedVersion: ext.pinned_version };
    }

    if (ext.kind === 'plugin_cli') {
      const command = ext.config.command || 'python3';
      const baseArgs = ext.config.args || [];
      const fullArgs = [...baseArgs, ...cliArgs];
      const { stdout, stderr } = await execFileAsync(command, fullArgs, {
        cwd: cwd || ext.config.cwd || process.cwd(),
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024
      });
      this.db.db.prepare(`
        UPDATE extensions SET status_level = 'callable', last_tested_at = ?, test_result_json = ? WHERE id = ?
      `).run(now, JSON.stringify({ ok: true, exitCode: 0, stdoutPreview: stdout.slice(0, 400) }), id);
      return { ok: true, exitCode: 0, stdout, stderr };
    }

    throw new Error(`未知扩展类型: ${ext.kind}`);
  }
}
