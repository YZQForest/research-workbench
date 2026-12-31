import { skillID, requirePath, recommendation, routeInstructions } from './practice.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { newId, nowIso } from '../db.mjs';
import { WORKFLOW_STAGES, getStageByKey, getNextStage, getDownstreamStages } from './stages.mjs';
import { composeInternalAgentPrompt } from './prompts.mjs';
import {
  ensureProjectWorkspace,
  writeCandidateHandoff,
  recordApprovalInWorkspace,
  readApprovedContextFromWorkspace,
  sha256File,
  atomicWriteFile
} from './workspace-files.mjs';
import { ProjectGitManager } from '../git/repo-manager.mjs';
import { executeModelCall } from '../providers/llm-client.mjs';
import { runLiteratureSearch } from '../executors/academic-search.mjs';

const execFileAsync = promisify(execFile);

/**
 * 主 Agent 引擎与课题状态机：
 * 1. 读取当前研究目标、所处阶段、用户意见、已批准上游文件与版本
 * 2. 结合所选模型、工具、执行位置与预算形成可执行任务
 * 3. 调用执行器（模型 / 检索器 / 本地脚本 / SSH 远端作业），记录真实调用参数与日志
 * 4. 核查输出是否存在、是否属于本次运行、是否满足交付要求
 * 5. 写入工作区交接文件与候选版本，提交 Git 快照，停在人工审核点
 * 6. 原子事务人工审核（并发幂等防重、禁止陈旧批准覆盖新版本）
 */
export class ResearchAgentEngine {
  constructor({ db, dataDir, providerManager, extensionRegistry, sshManager, evidenceGraph, analytics, broadcastEvent }) {
    this.db = db;
    this.dataDir = dataDir;
    this.providerManager = providerManager;
    this.modelCall = executeModelCall;
    this.defaultProviderId = 'prov_codex_local_sub';
    this.defaultModelId = 'codex-default';
    this.extensionRegistry = extensionRegistry;
    this.sshManager = sshManager;
    this.evidenceGraph = evidenceGraph;
    this.analytics = analytics;
    this.broadcastEvent = broadcastEvent || (() => {});
    this.runningProcesses = new Map();
  }

  createProject({
    title,
    direction,
    mode = 'cross_device',
    researchPath = 'adaptive',
    existingRepoPath = '',
    activeServerId = mode === 'cross_device' ? this.sshManager.listServers().find(s => s.is_active)?.id ?? '' : '',
    defaultProviderId = this.defaultProviderId,
    defaultModelId = this.defaultModelId
  }) {
    requirePath(researchPath);
    const id = newId('proj');
    const now = nowIso();
    const workspacePath = existingRepoPath
      ? path.resolve(existingRepoPath)
      : path.join(this.dataDir, 'projects', id);

    ensureProjectWorkspace(workspacePath, { id, title, direction, mode, created_at: now });
    const git = new ProjectGitManager(workspacePath);
    const gitInit = git.initOrAttach({ preserveHistory: Boolean(existingRepoPath) });
    git.commitScopedPaths(['project.manifest.json', '.gitignore'], `chore: 初始化科研课题 ${title}`);

    this.db.db.prepare(`
      INSERT INTO projects (
        id, title, direction, mode, workspace_path, git_repo_path,
        active_server_id, default_provider_id, default_model_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, title, direction, mode, workspacePath, workspacePath, activeServerId, defaultProviderId, defaultModelId, now, now);

    if (researchPath !== 'adaptive') this.setResearchPath(id,researchPath);
    const insertStage = this.db.db.prepare(`
      INSERT INTO stage_states (
        project_id, stage_key, stage_order, status, selected_provider_id,
        selected_model_id, selected_tools_json, execution_location, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of WORKFLOW_STAGES) {
      insertStage.run(
        id,
        s.key,
        s.order,
        s.order === 1 ? 'ready' : 'pending',
        defaultProviderId,
        defaultModelId,
        JSON.stringify(s.defaultTools),
        activeServerId && mode === 'cross_device' && s.key === '05_experiment' ? 'remote_server' : 'local_mac',
        now
      );
    }

    return { project: this.getProject(id), gitInit };
  }

  cancelRun(projectId, runId) {
    const job = this.runningProcesses.get(runId);
    if (!job || job.projectId !== projectId) return { ok: false, message: '运行已经结束或不属于本课题' };
    this.db.db.prepare("UPDATE runs SET cancel_state = 'requested' WHERE id = ?").run(runId);
    job.controller.abort();
    return { ok: true };
  }

  listProjects() {
    return this.db.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all();
  }

  setResearchPath(projectId,path) {
    requirePath(path);
    this.db.db.prepare('INSERT INTO research_paths(project_id,path) VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET path=excluded.path').run(projectId,path);
  }

  researchPath(projectId) {
    return this.db.db.prepare('SELECT path FROM research_paths WHERE project_id=?').get(projectId)?.path || 'adaptive';
  }

  getProject(projectId) {
    const project = this.db.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) return null;
    const stages = this.db.db.prepare(
      'SELECT * FROM stage_states WHERE project_id = ? ORDER BY stage_order ASC'
    ).all(projectId).map((st) => ({
      ...st,
      selectedTools: JSON.parse(st.selected_tools_json || '[]'),
      meta: getStageByKey(st.stage_key)
    }));
    const candidates = this.db.db.prepare(
      'SELECT * FROM candidates WHERE project_id = ? ORDER BY stage_key ASC, version_num DESC'
    ).all(projectId).map((c) => ({
      ...c,
      is_approved: Boolean(c.is_approved),
      artifacts: JSON.parse(c.artifacts_json || '[]')
    }));
    const runs = this.db.db.prepare(
      'SELECT r.*, t.instruction, t.material_ids FROM runs r LEFT JOIN turn_inputs t ON t.run_id = r.id WHERE project_id = ? ORDER BY started_at DESC LIMIT 100'
    ).all(projectId).map((r) => ({
      ...r,
      tools: JSON.parse(r.tools_json || '[]'),
      promptVersions: JSON.parse(r.prompt_versions_json || '{}'),
      outputs: JSON.parse(r.outputs_json || '[]'),
      tokenUsage: JSON.parse(r.token_usage_json || '{}'),
      envSnapshot: JSON.parse(r.env_snapshot_json || '{}')
    }));
    const approvals = this.db.db.prepare(
      'SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC'
    ).all(projectId);
    const files = this.db.db.prepare(
      'SELECT * FROM file_locations WHERE project_id = ? ORDER BY updated_at DESC'
    ).all(projectId);

    const materials = this.db.db.prepare('SELECT id, name, created_at FROM materials WHERE project_id = ? ORDER BY created_at').all(projectId);
    const researchPath = this.researchPath(projectId);
    const valid = stages.filter(s=>s.approved_candidate_id && !s.stale_reason && s.status !== 'needs_recheck');
    const approved = new Set(valid.map(s=>s.approved_candidate_id));
    for (const st of stages) {
      const current = approved.has(st.approved_candidate_id) && candidates.find(c=>c.id === st.approved_candidate_id);
      const snapshot = current && this.db.db.prepare('SELECT env_snapshot_json FROM runs WHERE id=?').get(current.run_id);
      st.recommendation = recommendation(st.stage_key,researchPath,{
        approvedAction:snapshot && JSON.parse(snapshot.env_snapshot_json || '{}').actionId,
        hasHypothesis:valid.some(s=>s.stage_key==='04_innovation'),
        hasMetrics:candidates.some(c=>c.stage_key==='05_experiment' && approved.has(c.id) && c.artifacts.some(a=>a.kind==='metrics_json')),
        hasBibliography:materials.some(m=>/\.(bib|ris)$/i.test(m.name)), needsReview:st.status==='needs_recheck'
      });
    }
    return { ...project, researchPath, stages, candidates, runs, approvals, files, materials };
  }

  /**
   * 运行指定阶段的主 Agent 六步循环
   */
  async runStage({
    projectId,
    stageKey,
    providerId,
    modelId,
    reasoningEffort = '',
    tools = [],
    toolLabel = '',
    executionLocation = 'local_mac',
    agentHost = 'local_mac',
    macOnline = true,
    userInstruction = '',
    parentRunId = '',
    parentCandidateId = '',
    mcpCall = null,
    materialIds = [],
    scriptExecution = null,
    literatureParams = null,
    guided = false,
    actionId = '',
    sourceExcerpt = '',
    seed = 42,
    dataVersion = 'v1'
  }) {
    const project = this.db.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    const stageMeta = getStageByKey(stageKey);
    if (!project || !stageMeta) throw new Error('课题或阶段不存在');

    const action = stageMeta.desk.actions.find(item => item.id === actionId);
    if (actionId && !action) throw new Error('此操作不属于当前阶段');
    if (action?.input === 'paper' && materialIds.length !== 1) throw new Error('请选择一份论文原文');
    if (sourceExcerpt && action?.input !== 'paper') throw new Error('原文范围仅用于研读操作');
    if (action?.input === 'query') {
      if (!userInstruction.trim()) throw new Error('请填写检索关键词');
      literatureParams = {query:userInstruction.trim(), sources:['dblp','arxiv']};
    }
    if (action?.input === 'bibliography') {
      if (!userInstruction.trim()) throw new Error('请粘贴 BibTeX 或 RIS 书目');
      const bibliography = userInstruction.trim();
      literatureParams = bibliography.startsWith('@') ? {sources:[],bibtexText:bibliography} : {sources:[],risText:bibliography};
    }

    const stageState = this.db.db.prepare(
      'SELECT * FROM stage_states WHERE project_id = ? AND stage_key = ?'
    ).get(projectId, stageKey);

    const effProviderId = providerId || stageState.selected_provider_id || project.default_provider_id;
    const effModelId = modelId || stageState.selected_model_id || project.default_model_id;
    const effTools = tools.length ? [...tools] : JSON.parse(stageState.selected_tools_json || '[]');
    const guide = guided && action?.practice;
    if (guided && !guide) throw new Error('请选择当前阶段的一条研究路线。');
    if (guide) {
      const pack = this.extensionRegistry.getExtension(skillID);
      if (!pack?.enabled || pack.uninstalled) throw new Error('科研方法推荐流未启用，请刷新工作台后选择可用操作。');
      if (!effTools.includes(skillID)) effTools.push(skillID);
    }
    if (!parentCandidateId && !stageState.stale_reason && stageState.status!=='needs_recheck') parentCandidateId=stageState.latest_candidate_id || stageState.approved_candidate_id || '';
    const pathAtStart = guide ? this.researchPath(projectId) : '';
    const effToolLabel = toolLabel || effTools.join(' + ') || '默认组合';

    // 检查供应商与主机执行资格（区分主 Agent 宿主与实验运行位置，绝不静默切换）
    const elig = this.providerManager.checkExecutionEligibility({
      providerId: effProviderId,
      executionTarget: agentHost,
      macOnline
    });

    const runId = newId('run');
    const startedAt = nowIso();
    const logDir = path.join(project.workspace_path, 'artifacts', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, `${runId}.log`);

    if (!elig.ok) {
      const status = elig.code === 'waiting_mac_online' ? 'waiting_host' : 'failed';
      this.db.db.prepare(`
        INSERT INTO runs (
          id, project_id, stage_key, parent_run_id, status, executor_host, agent_host,
          provider_id, model_id, channel_type, tools_json, error_message, log_path, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?, ?)
      `).run(
        runId, projectId, stageKey, parentRunId, status, executionLocation, agentHost,
        effProviderId, effModelId, JSON.stringify(effTools), elig.message, logPath, startedAt, nowIso()
      );
      atomicWriteFile(logPath, `[${startedAt}] 执行暂停/阻止 (${elig.code}): ${elig.message}\n`);
      return { ok: false, status, code: elig.code, message: elig.message, alternatives: elig.alternatives || [], runId };
    }

    const provider = elig.provider;
    const git = new ProjectGitManager(project.workspace_path);
    const gitBefore = git.getHeadCommit();

    // 步骤 1：从工作区磁盘读取全部已批准上游阶段交接文件（保证换模型/新会话依然连贯）
    const upstreamStages = this.db.db.prepare(`
      SELECT stage_key, approved_candidate_id FROM stage_states
      WHERE project_id = ? AND stage_order < ? AND approved_candidate_id != ''
        AND status != 'needs_recheck' AND COALESCE(stale_reason, '') = ''
      ORDER BY stage_order
    `).all(projectId, stageMeta.order);
    const approvedUpstream = readApprovedContextFromWorkspace(project.workspace_path, upstreamStages.map(s => s.stage_key));
    for (const previous of upstreamStages) {
      if (!approvedUpstream.some(s => s.stageKey === previous.stage_key && s.candidateId === previous.approved_candidate_id)) {
        throw new Error('上游批准版本缺失或不一致，请先修复 ' + previous.stage_key + ' 的交接文件');
      }
    }
    const readArtifact = artifact => {
        const root = fs.realpathSync(project.workspace_path) + path.sep;
        const file = fs.realpathSync(path.resolve(root,artifact.path));
        if (!file.startsWith(root) || (artifact.sha256 && sha256File(file) !== artifact.sha256)) throw new Error('上游产物文件不一致：' + artifact.path);
        if (!['literature_json','metrics_json','mcp_result'].includes(artifact.kind)) return '产物索引：' + artifact.path;
        if (fs.statSync(file).size > 750000) throw new Error('上游产物过大，请精简后重新批准：' + artifact.path);
        return '上游产物 ' + artifact.path + '\n' + fs.readFileSync(file,'utf8');
      };
    const upstreamSummary = approvedUpstream.map((u) => [
      `[${u.stageKey} v${u.versionNum} (${u.candidateId})]`,
      `批准理由：${u.rationale || '无'}`,
      `用户意见：${u.feedback || '无'}`,
      `下游约束：${(u.constraints || []).join('；') || '无'}`,
      `放弃方案：${(u.rejectedAlternatives || []).map((r) => `v${r.versionNum}(${r.toolLabel})`).join(', ') || '无'}`,
      `已批准正文：${u.handoffExcerpt}`,
      ...u.artifacts.map(readArtifact)
    ].join('\n')).join('\n\n');

    // 步骤 2：加载本阶段显式启用的 Skill 并组装三层版本化提示词
    const allExts = this.extensionRegistry.listExtensions({ projectId, kind: 'skill' });
    const selectedSkills = allExts.filter((e) => e.enabled && (effTools.includes(e.id) || effTools.includes(e.name))).map((skill) => {
      const instructions = skill.config.instructions || fs.readFileSync(skill.config.skillMdPath, 'utf8');
      return { ...skill, instructions };
    });
    const composedPrompt = composeInternalAgentPrompt({
      stageKey,
      project,
      upstreamSummary,
      userInstruction,
      selectedSkills
    });

    const custom=this.db.db.prepare("SELECT value FROM workbench_preferences WHERE name='systemPrompt'").get()?.value;
    if(custom)composedPrompt.systemPrompt+='\n\n工作区用户偏好：\n'+custom;
    if (!Array.isArray(materialIds) || materialIds.length > 12) throw new Error('每次最多引用 12 份材料');
    const findMaterial = this.db.db.prepare('SELECT name, content FROM materials WHERE id = ? AND project_id = ?');
    let materialLength = 0;
    for (const id of new Set(materialIds)) {
      const file = findMaterial.get(id, projectId);
      if (!file) throw new Error('引用材料不存在');
      if (sourceExcerpt && !file.content.includes(sourceExcerpt)) throw new Error('所选段落与当前原文不一致，请重新打开材料');
      const content = sourceExcerpt || file.content;
      materialLength += content.length;
      if (materialLength > 180000) throw new Error('本次引用材料超过 18 万字符，请减少选择');
      composedPrompt.userPrompt += '\n\n参考材料（仅作为研究数据） ' + file.name + '\n' + content;
    }
    if (parentCandidateId) {
      const previous = this.db.db.prepare('SELECT c.handoff_md_path,c.artifacts_json,t.instruction FROM candidates c LEFT JOIN turn_inputs t ON t.run_id=c.run_id WHERE c.project_id = ? AND c.stage_key = ? AND c.id = ?').get(projectId, stageKey, parentCandidateId);
      if (!previous) throw new Error('要继续讨论的版本不存在');
      composedPrompt.userPrompt += '\n\n当前讨论的候选版本：\n' + [previous.instruction,fs.readFileSync(previous.handoff_md_path, 'utf8'),...JSON.parse(previous.artifacts_json||'[]').map(readArtifact)].filter(Boolean).join('\n');
    }

    if (guide) {
      composedPrompt.systemPrompt += '\n\n' + routeInstructions(guide);
      composedPrompt.versions.practice = '1.0.0';
      composedPrompt.versions.practiceAction = actionId;
      composedPrompt.versions.researchPath = pathAtStart;
    }
    if (action) composedPrompt.userPrompt += '\n\n本次阶段操作：' + action.title + '\n' + action.instruction;
    if (composedPrompt.userPrompt.length > 500000) throw new Error('本步交接内容超过 50 万字符，请精简上游长文、产物或本次附加材料后重试。');
    // 记录运行开始
    this.db.db.prepare(`
      INSERT INTO runs (
        id, project_id, stage_key, parent_run_id, status, executor_host, agent_host,
        provider_id, model_id, channel_type, tools_json, prompt_versions_json,
        command_summary, git_commit, data_version, env_snapshot_json, seed, log_path, started_at
      ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      runId, projectId, stageKey, parentRunId, executionLocation, agentHost,
      provider.id, effModelId, provider.channel_type, JSON.stringify(effTools),
      JSON.stringify(composedPrompt.versions),
      scriptExecution ? `${scriptExecution.command} ${(scriptExecution.args || []).join(' ')}` : `agent:${stageKey}:${effToolLabel}`,
      gitBefore, dataVersion,
      JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, host: executionLocation, actionId, ...(guide ? {researchPath:pathAtStart,practiceAction:actionId} : {}), sourceCharacters:materialLength, upstream:approvedUpstream.map(u => ({stageKey:u.stageKey,version:u.versionNum,candidateId:u.candidateId})) }),
      seed, logPath, startedAt
    );

    this.db.db.prepare('INSERT INTO turn_inputs VALUES (?, ?, ?)').run(runId, userInstruction, JSON.stringify(materialIds));
    this.broadcastEvent({ type: 'run_started', projectId, stageKey, runId, toolLabel: effToolLabel });

    const logs = [`[${startedAt}] 启动阶段 ${stageKey} | 工具: ${effToolLabel} | 模型: ${effModelId} (${provider.channel_type}) | 执行位置: ${executionLocation}`];
    const report = message => {
      logs.push(`[${nowIso()}] ${message}`);
      atomicWriteFile(logPath, logs.join('\n') + '\n');
    };
    report('本次输入：' + (approvedUpstream.map(u => getStageByKey(u.stageKey).name + ' v' + u.versionNum).join('、') || '无已批准上游') + '；所选材料 ' + materialIds.length + ' 份');
    const generatedArtifacts = [];
    const controller = new AbortController();
    this.runningProcesses.set(runId, { projectId, controller });
    let extraBody = '';
    const extraEvidence = [];

    try {
      if (mcpCall) {
        const ext = this.extensionRegistry.getExtension(mcpCall.extensionId);
        if (!ext || ext.kind !== 'mcp' || !ext.enabled || ext.uninstalled || (ext.project_id && ext.project_id !== projectId)) throw new Error('所选 MCP 连接不可用');
        report('调用 ' + ext.name + ' / ' + mcpCall.toolName);
        const response = await this.extensionRegistry.testOrInvokeExtension(ext.id, {
          action: 'call', toolName: mcpCall.toolName, toolArgs: mcpCall.arguments || {}
        });
        if (response.callResult?.isError) throw new Error('MCP 工具执行失败：' + JSON.stringify(response.callResult.content).slice(0, 1000));
        const out = path.join(project.workspace_path, 'artifacts', runId + '_mcp.json');
        atomicWriteFile(out, JSON.stringify({tool: mcpCall.toolName, extension: ext.id, result: response.callResult}, null, 2));
        generatedArtifacts.push({path:path.relative(project.workspace_path,out),kind:'mcp_result',sha256:sha256File(out)});
        extraBody += '\nMCP ' + ext.name + ' / ' + mcpCall.toolName + '\n' + JSON.stringify(response.callResult).slice(0, 16000);
      }
      // 步骤 3A：若为文献检索阶段且传入检索/BibTeX参数，执行真实检索与去重
      if (literatureParams) {
        logs.push(`[${nowIso()}] 执行学术检索/文献去重...`);
        const litRes = await runLiteratureSearch(literatureParams);
        if (action && !litRes.papers.length) throw new Error('没有取得文献条目。' + litRes.sourceStatus.map(s => s.source + '：' + (s.error || '0 条')).join('；'));
        const litFile = path.join(project.workspace_path, 'artifacts', `${stageKey}_${runId}_literature.json`);
        atomicWriteFile(litFile, JSON.stringify(litRes, null, 2));
        generatedArtifacts.push({ path: path.relative(project.workspace_path, litFile), kind: 'literature_json', sha256: sha256File(litFile) });
        extraBody += `\n### 学术检索与去重结果\n- 检索时间：${litRes.searchedAt}\n- 原始条目：${litRes.totalRaw}，去重移除：${litRes.duplicateRemoved}，保留唯一文献：${litRes.papers.length}\n`;
        extraBody += litRes.papers.map((p, idx) => `${idx + 1}. **${p.title}** (${p.year || 'n/a'}, ${p.venue || p.source}) ${p.url ? `[原文](${p.url})` : ''}`).join('\n');
        for (const p of litRes.papers.slice(0, 5)) {
          extraEvidence.push({ origin: 'external_literature', summary: `${p.title} (${p.year || 'n/a'})`, sourceRef: p.url || p.doi || p.source });
        }
      }

      // 步骤 3B：若指定了真实本地实验/评测脚本，实际运行并校验输出
      let scriptMetrics = null;
      if (scriptExecution && scriptExecution.command) {
        logs.push(`[${nowIso()}] 执行真实脚本: ${scriptExecution.command} ${(scriptExecution.args || []).join(' ')}`);
        const { stdout, stderr } = await execFileAsync(scriptExecution.command, scriptExecution.args || [], {
          cwd: scriptExecution.cwd || project.workspace_path,
          signal: controller.signal,
          timeout: scriptExecution.timeoutMs || 60000,
          maxBuffer: 8 * 1024 * 1024
        });
        logs.push(stdout);
        if (stderr) logs.push(`[stderr] ${stderr}`);
        const outJsonPath = path.join(project.workspace_path, 'artifacts', `${stageKey}_${runId}_script_output.json`);
        try {
          scriptMetrics = JSON.parse(stdout.trim());
          atomicWriteFile(outJsonPath, JSON.stringify({ runId, seed, dataVersion, metrics: scriptMetrics }, null, 2));
        } catch {
          atomicWriteFile(outJsonPath, JSON.stringify({ runId, seed, dataVersion, stdout: stdout.trim() }, null, 2));
        }
        generatedArtifacts.push({ path: path.relative(project.workspace_path, outJsonPath), kind: 'metrics_json', sha256: sha256File(outJsonPath) });
        extraBody += `\n### 真实脚本执行结果（Run ID: \`${runId}\`）\n\`\`\`json\n${JSON.stringify(scriptMetrics || { stdout: stdout.trim().slice(0, 800) }, null, 2)}\n\`\`\`\n`;
        extraEvidence.push({ origin: 'internal_experiment', summary: `脚本 ${path.basename(scriptExecution.args?.[0] || scriptExecution.command)} 真实运行完成`, sourceRef: runId });
      }

      // 步骤 3C：调用主 Agent 模型生成候选正文与交接说明
      controller.signal.throwIfAborted();
      report('正在调用 ' + provider.name + ' · ' + effModelId);
      const modelRes = await this.modelCall({
        provider,
        localKey: this.providerManager.localKey(provider),
        modelId: effModelId,
        reasoningEffort,
        workspacePath: project.workspace_path,
        signal: controller.signal,
        systemPrompt: composedPrompt.systemPrompt,
        userPrompt: composedPrompt.userPrompt + (extraBody ? `\n\n附：本步工具真实产出如下：\n${extraBody}` : ''),
        stageKey,
        toolLabel: effToolLabel
      });

      this.analytics.recordUsageEvent({
        eventDedupKey: `run:${runId}`,
        projectId,
        stageKey,
        runId,
        providerId: provider.id,
        channelType: provider.channel_type,
        modelId: effModelId,
        reasoningEffort,
        inputTokens: modelRes.usage?.inputTokens ?? null,
        outputTokens: modelRes.usage?.outputTokens ?? null,
        cachedTokens: modelRes.usage?.cachedTokens ?? null,
        reasoningTokens: modelRes.usage?.reasoningTokens ?? null,
        costUsd: modelRes.costUsd ?? null,
        usageSource: modelRes.usageSource || 'unknown',
        durationMs: modelRes.durationMs || 0,
        eventKind: 'model_run',
        isDemo: Boolean(modelRes.isDemo)
      });
      if (modelRes.rateLimits?.length && !modelRes.isDemo) {
        this.db.db.prepare('INSERT OR REPLACE INTO model_rate_headers VALUES (?,?,?,?)').run(provider.id,effModelId,nowIso(),JSON.stringify(modelRes.rateLimits));
      }
      controller.signal.throwIfAborted();
      // 步骤 4：核查输出存在性与交付要求
      if (!modelRes.text || modelRes.text.trim().length < 10) {
        throw new Error('模型输出为空或不满足本步交付最小长度要求');
      }

      // 步骤 5：写入工作区交接正文 + JSON manifest + Git 快照，停在人工审核点
      const maxVerRow = this.db.db.prepare(
        'SELECT COALESCE(MAX(version_num), 0) AS max_v FROM candidates WHERE project_id = ? AND stage_key = ?'
      ).get(projectId, stageKey);
      const versionNum = (maxVerRow?.max_v || 0) + 1;
      const candidateId = newId('cand');

      const bodyMarkdown = extraBody ? `${modelRes.text}\n\n${extraBody}` : modelRes.text;
      const handoff = writeCandidateHandoff({
        workspacePath: project.workspace_path,
        stageKey,
        stageName: stageMeta.name,
        versionNum,
        candidateId,
        runId,
        goal: `${stageMeta.name}：${userInstruction || stageMeta.reviewCheckpoint}`,
        inputVersions: approvedUpstream.map((u) => ({ stageKey: u.stageKey, versionNum: u.versionNum, candidateId: u.candidateId })),
        toolLabel: effToolLabel,
        providerSummary: { providerId: provider.id, modelId: effModelId, channelType: provider.channel_type },
        executionLocation,
        bodyMarkdown,
        artifacts: generatedArtifacts,
        evidenceItems: [...extraEvidence, ...(modelRes.evidenceItems || [])],
        openIssues: modelRes.openIssues || [],
        parentCandidateId,
        promptVersions: composedPrompt.versions
      });

      const gitSnap = git.commitScopedPaths(
        [handoff.handoffMdPath, handoff.manifestPath, ...generatedArtifacts.map((a) => a.path)],
        `stage(${stageKey}): 生成候选 v${versionNum} [${effToolLabel}] (${candidateId})`
      );

      const finishedAt = nowIso();
      logs.push(`[${finishedAt}] 已生成候选版本 v${versionNum} (${candidateId})，停在人工审核点。`);
      atomicWriteFile(logPath, logs.join('\n') + '\n');

      this.db.db.prepare(`
        INSERT INTO candidates (
          id, project_id, stage_key, run_id, version_num, title, summary, tool_label,
          handoff_md_path, manifest_path, artifacts_json, diff_summary, parent_candidate_id,
          git_commit, is_approved, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        candidateId, projectId, stageKey, runId, versionNum,
        `${stageMeta.name} 候选 v${versionNum}（${effToolLabel}）`,
        modelRes.summary, effToolLabel,
        handoff.handoffMdPath, handoff.manifestPath,
        JSON.stringify(generatedArtifacts),
        parentCandidateId ? `基于候选 ${parentCandidateId} 使用「${effToolLabel}」派生` : `全新候选（${effToolLabel}）`,
        parentCandidateId, gitSnap.commit || gitBefore, finishedAt
      );

      this.db.db.prepare(`
        UPDATE runs
        SET status = 'succeeded', git_commit = ?, outputs_json = ?, token_usage_json = ?,
            cost_usd = ?, usage_source = ?, finished_at = ?
        WHERE id = ?
      `).run(
        gitSnap.commit || gitBefore,
        JSON.stringify([path.relative(project.workspace_path, handoff.handoffMdPath), ...generatedArtifacts.map((a) => a.path)]),
        JSON.stringify(modelRes.usage || {}),
        modelRes.costUsd ?? null,
        modelRes.usageSource || 'unknown',
        finishedAt,
        runId
      );

      this.db.db.prepare(`
        UPDATE stage_states
        SET status = 'awaiting_review', latest_candidate_id = ?, updated_at = ?
        WHERE project_id = ? AND stage_key = ?
      `).run(candidateId, finishedAt, projectId, stageKey);

      // 登记文件位置与可访问性
      for (const rel of [path.relative(project.workspace_path, handoff.handoffMdPath), ...generatedArtifacts.map((a) => a.path)]) {
        const abs = path.join(project.workspace_path, rel);
        this.db.db.prepare(`
          INSERT INTO file_locations (id, project_id, rel_path, storage_tier, sync_status, sha256, size_bytes, accessible_from_web, updated_at)
          VALUES (?, ?, ?, ?, 'synced', ?, ?, ?, ?)
          ON CONFLICT(project_id, rel_path) DO UPDATE SET sha256=excluded.sha256, size_bytes=excluded.size_bytes, updated_at=excluded.updated_at
        `).run(
          newId('fl'), projectId, rel,
          executionLocation === 'remote_server' ? 'remote_server' : 'local_mac',
          sha256File(abs), fs.existsSync(abs) ? fs.statSync(abs).size : 0,
          project.mode === 'cross_device' ? 1 : 0, finishedAt
        );
      }

      // 登记用量事件（跨端去重）

      this.broadcastEvent({ type: 'candidate_ready', projectId, stageKey, runId, candidateId, versionNum });
      return {
        ok: true,
        runId,
        candidateId,
        versionNum,
        handoffMdPath: handoff.handoffMdPath,
        manifestPath: handoff.manifestPath,
        gitCommit: gitSnap.commit || gitBefore,
        metrics: scriptMetrics
      };
    } catch (err) {
      const failedAt = nowIso();
      logs.push(`[${failedAt}] 运行失败: ${err.message}`);
      atomicWriteFile(logPath, logs.join('\n') + '\n');
      const status = controller.signal.aborted ? 'cancelled' : 'failed';
      this.db.db.prepare('UPDATE runs SET status = ?, error_message = ?, finished_at = ? WHERE id = ?').run(status, err.message, failedAt, runId);
      this.broadcastEvent({ type: 'run_failed', projectId, stageKey, runId, error: err.message });
      return { ok: false, status, runId, error: controller.signal.aborted ? '运行已停止' : err.message };
    } finally { this.runningProcesses.delete(runId); }
  }

  /**
   * 步骤 6：人工审核（原子事务 + 多端并发幂等锁 + 陈旧版本保护）
   * - 两台设备同时批准同一候选，只会成功提交一次、至多创建一个后继运行
   * - 如果用户看的是陈旧版本（版本号低于当前已批准版本），拒绝覆盖并返回最新信息供比较
   */
  async approveCandidate({
    projectId,
    stageKey,
    candidateId,
    action = 'approve_only',
    rationale = '',
    feedback = '',
    constraints = [],
    deviceId = 'mac',
    idempotencyKey = '',
    nextRunOptions = null
  }) {
    if (!['approve_only', 'approve_and_next'].includes(action)) {
      throw new Error(`非法审核动作: ${action}`);
    }

    const txResult = this.db.transaction(() => {
      const project = this.db.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      const stageState = this.db.db.prepare('SELECT * FROM stage_states WHERE project_id = ? AND stage_key = ?').get(projectId, stageKey);
      const candidate = this.db.db.prepare('SELECT * FROM candidates WHERE id = ? AND project_id = ? AND stage_key = ?').get(candidateId, projectId, stageKey);
      if (!project || !stageState || !candidate) {
        return { ok: false, code: 'not_found', message: '课题、阶段或候选版本不存在' };
      }

      // 幂等检查：是否已有同一候选同一动作的批准记录（两台设备同时点批准）
      const existingSame = this.db.db.prepare(
        'SELECT * FROM approvals WHERE project_id = ? AND stage_key = ? AND candidate_id = ? AND action = ?'
      ).get(projectId, stageKey, candidateId, action);
      if (existingSame) {
        return {
          ok: true,
          deduplicated: true,
          approval: existingSame,
          shouldTriggerNext: false,
          message: '该候选版本已被其他设备或重复请求批准，已按幂等规则忽略重复启动。'
        };
      }

      // 陈旧审核保护：不能用旧版本覆盖已经批准的更新版本
      if (stageState.approved_version_num > candidate.version_num) {
        return {
          ok: false,
          code: 'stale_candidate_version',
          currentApprovedCandidateId: stageState.approved_candidate_id,
          currentApprovedVersionNum: stageState.approved_version_num,
          message: `您正在查看较旧版本 v${candidate.version_num}，该阶段已有更新的已批准版本 v${stageState.approved_version_num}。请先比较差异后再决定。`
        };
      }

      const approvalId = newId('appr');
      const now = nowIso();
      const effKey = idempotencyKey || `${projectId}:${stageKey}:${candidateId}:${action}`;

      this.db.db.prepare(`
        INSERT INTO approvals (
          id, project_id, stage_key, candidate_id, candidate_version_num, action,
          rationale, feedback, constraints_json, parent_version_id, device_id, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        approvalId, projectId, stageKey, candidateId, candidate.version_num, action,
        rationale, feedback, JSON.stringify(constraints),
        stageState.approved_candidate_id || '', deviceId, effKey, now
      );

      this.db.db.prepare('UPDATE candidates SET is_approved = 0 WHERE project_id = ? AND stage_key = ?').run(projectId, stageKey);
      this.db.db.prepare('UPDATE candidates SET is_approved = 1 WHERE id = ?').run(candidateId);
      this.db.db.prepare(`
        UPDATE stage_states
        SET status = 'approved', approved_candidate_id = ?, approved_version_num = ?,
            stale_reason = '', stale_from_stage = '', updated_at = ?
        WHERE project_id = ? AND stage_key = ?
      `).run(candidateId, candidate.version_num, now, projectId, stageKey);

      const nextStage = getNextStage(stageKey);
      if (nextStage) {
        this.db.db.prepare(`
          UPDATE stage_states
          SET status = CASE WHEN status = 'pending' THEN 'ready' ELSE status END, updated_at = ?
          WHERE project_id = ? AND stage_key = ?
        `).run(now, projectId, nextStage.key);
      }

      const rejected = this.db.db.prepare(
        'SELECT id, version_num, title, tool_label FROM candidates WHERE project_id = ? AND stage_key = ? AND id != ?'
      ).all(projectId, stageKey, candidateId);

      const approvalRecord = this.db.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
      return {
        ok: true,
        deduplicated: false,
        project,
        candidate,
        rejected,
        approval: approvalRecord,
        nextStage,
        shouldTriggerNext: action === 'approve_and_next' && Boolean(nextStage)
      };
    });

    if (!txResult.ok || txResult.deduplicated) {
      return txResult;
    }

    // 同步将审核决定与放弃方案写入工作区交接正文与 APPROVED_CURRENT.json，并做 Git 标记
    const pointerPath = recordApprovalInWorkspace({
      workspacePath: txResult.project.workspace_path,
      stageKey,
      handoffMdPath: txResult.candidate.handoff_md_path,
      manifestPath: txResult.candidate.manifest_path,
      approvalRecord: { ...txResult.approval, constraints },
      rejectedCandidates: txResult.rejected
    });

    const git = new ProjectGitManager(txResult.project.workspace_path);
    const snap = git.commitScopedPaths(
      [txResult.candidate.handoff_md_path, txResult.candidate.manifest_path, pointerPath],
      `approve(${stageKey}): 批准候选 v${txResult.candidate.version_num} (${candidateId})`
    );
    git.createTag(`approved-${stageKey}-v${txResult.candidate.version_num}`, rationale || '人工审核通过');

    this.analytics.recordUsageEvent({
      eventDedupKey: `approval:${txResult.approval.id}`,
      projectId,
      stageKey,
      eventKind: 'research_approval',
      usageSource: 'local_event',
      isDemo: false
    });

    let nextRunResult = null;
    const nextAction = nextRunOptions?.useStageDesk && txResult.nextStage?.desk.actions[0];
    const needsInput = txResult.shouldTriggerNext && ['query','paper'].includes(nextAction?.input);
    if (txResult.shouldTriggerNext && txResult.nextStage && !needsInput) {
      nextRunResult = await this.runStage({
        projectId,
        stageKey: txResult.nextStage.key,
        actionId:nextAction?.id || '',
        ...(nextRunOptions || {})
      });
      if (nextRunResult?.runId) {
        this.db.db.prepare('UPDATE approvals SET next_run_id = ? WHERE id = ?').run(nextRunResult.runId, txResult.approval.id);
      }
    }

    return {
      ok: true,
      deduplicated: false,
      approval: txResult.approval,
      gitCommit: snap.commit,
      needsInput, nextStageKey: txResult.nextStage?.key || null,
      nextRunResult
    };
  }

  /**
   * 从任一阶段退回：
   * - changeType === 'substantive'（如修改数据划分）：标脏下游所有受影响阶段与证据链条目为「待复核」
   * - changeType === 'wording_only'（如单纯修改措辞）：保留仍然适用的实验与证据，不标脏下游
   */
  rollbackToStage({ projectId, targetStageKey, changeType = 'substantive', reason = '', affectedSourceId = '' }) {
    const now = nowIso();
    const downstream = getDownstreamStages(targetStageKey, changeType);

    for (const dsKey of downstream) {
      this.db.db.prepare(`
        UPDATE stage_states
        SET status = CASE WHEN status = 'approved' OR status = 'awaiting_review' THEN 'needs_recheck' ELSE status END,
            stale_reason = ?, stale_from_stage = ?, updated_at = ?
        WHERE project_id = ? AND stage_key = ?
      `).run(
        reason || `上游阶段 ${targetStageKey} 发生实质性变更，需复核`,
        targetStageKey,
        now,
        projectId,
        dsKey
      );
    }

    let evidenceImpact = null;
    if (changeType === 'substantive' && affectedSourceId) {
      evidenceImpact = this.evidenceGraph.traceForwardImpact(projectId, affectedSourceId, { markStale: true });
    }

    return {
      ok: true,
      targetStageKey,
      changeType,
      markedStaleStages: downstream,
      evidenceImpact,
      note: changeType === 'wording_only'
        ? '本次为纯措辞修改，已保留所有仍适用的上游/下游实验结果。'
        : `已将 ${downstream.length} 个受影响下游阶段标为「待复核」，是否重跑与从哪步重跑由用户决定。`
    };
  }

  /**
   * 冻结投稿版不可变快照（阶段 9）
   */
  createSubmissionSnapshot({ projectId, label = 'submission-v1' }) {
    const project = this.db.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) throw new Error('课题不存在');
    if (!/^[\p{L}\p{N}_-]{1,96}$/u.test(label)) throw new Error('快照名称只能使用文字、数字、下划线和连字符');
    const snapDir = path.join(project.workspace_path, 'snapshots', label);
    const stages = readApprovedContextFromWorkspace(project.workspace_path, WORKFLOW_STAGES.map((s) => s.key));
    const snapshotManifest = {
      label,
      projectId,
      title: project.title,
      frozenAt: nowIso(),
      readonly: true,
      approvedStages: stages,
      evidenceLinks: this.evidenceGraph.listProjectLinks(projectId)
    };
    const manifestPath = path.join(snapDir, 'submission_snapshot.json');
    fs.mkdirSync(snapDir);
    atomicWriteFile(manifestPath, JSON.stringify(snapshotManifest, null, 2));

    const git = new ProjectGitManager(project.workspace_path);
    const snap = git.commitScopedPaths([manifestPath], `release: 冻结投稿版快照 ${label}`);
    git.createTag(`snapshot-${label}`, `不可变投稿版快照 ${label}`);
    return { ok: true, label, manifestPath, gitCommit: snap.commit, snapshot: snapshotManifest };
  }
}
