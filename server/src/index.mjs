import {effortChoices} from './providers/reasoning.mjs';
import {analyzePlan,readPlan} from './workflow/project-plan.mjs';
import {addRouterMedia} from './providers/catalog.mjs';
import {generationKind,mediaChannel} from './providers/media-capabilities.mjs';
import {sessions} from './assistant-sessions.mjs';
import {mediaRequest} from './providers/media.mjs';
import os from 'node:os';
import {priceDirectory,advise} from './providers/advisor.mjs';
import {executeModelCall} from './providers/llm-client.mjs';
import {APP_VERSION, checkUpdate} from './updates/check.mjs';
import {readLedger} from './analytics/ledger.mjs';
import {AccountQuotas} from './analytics/quota.mjs';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WorkbenchDB, nowIso } from './db.mjs';
import { WORKFLOW_STAGES } from './workflow/stages.mjs';
import { PROMPT_REGISTRY_VERSION, GLOBAL_PROMPT, STAGE_PROMPTS } from './workflow/prompts.mjs';
import { auditWorkspaceConsistency } from './workflow/workspace-files.mjs';
import { ProviderManager } from './providers/manager.mjs';
import { ExtensionRegistry } from './extensions/registry.mjs';
import { RemoteHostManager } from './executors/remote-host.mjs';
import { EvidenceGraph } from './evidence/graph.mjs';
import { ExternalAIBridge } from './external-ai/bridge.mjs';
import { AnalyticsAndProfile } from './analytics/profile.mjs';
import { ResearchAgentEngine } from './workflow/agent-loop.mjs';
import { GitHubSync } from './git/github-sync.mjs';
import { ProjectGitManager } from './git/repo-manager.mjs';
import { runLocalEnvironmentCheck, checkStageReadiness } from './env/doctor.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const WEB_DIR = path.join(PROJECT_ROOT, 'web');
const BUILTIN_SKILLS_DIR = path.join(PROJECT_ROOT, 'server/skills');

const MIME_TYPES = {
  '.mjs': 'text/javascript',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

export function createWorkbenchServer({
  dataDir = process.env.WORKBENCH_DATA_DIR || path.join(os.homedir(),'reaserchworkbench'),
  authToken = process.env.WORKBENCH_AUTH_TOKEN || '',
  host = '127.0.0.1',
  port = Number(process.env.WORKBENCH_PORT || 18920)
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new WorkbenchDB(path.join(dataDir, 'workbench.db'));
  db.db.exec("CREATE TABLE IF NOT EXISTS media_jobs(id TEXT PRIMARY KEY,provider TEXT NOT NULL,remote_id TEXT NOT NULL,file TEXT)");
  db.db.exec('CREATE TABLE IF NOT EXISTS favorite_models(provider TEXT NOT NULL,model TEXT NOT NULL,PRIMARY KEY(provider,model))');
  const reconciledRuns = db.reconcileRunsOnStartup();

  const sseClients = new Set();
  const broadcastEvent = (evt) => {
    const payload = `data: ${JSON.stringify({ ...evt, ts: nowIso() })}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  };

  const providerManager = new ProviderManager(db);
  // Upgrade account inventories once; old source directories only cached text models.
  const directoryUpgrades=[];
  if(process.env.WORKBENCH_DESKTOP_SESSION) {
    for(const p of providerManager.listProviders().filter(p=>p.enabled && p.channel_type==='api_key' && p.quota?.namesVersion!==3)){
      if(providerManager.localKey(p))directoryUpgrades.push(providerManager.refreshModels(p.id).catch(()=>{}));
      else if(mediaChannel(p)==='router' && p.quota?.inventory?.length && !p.quota.mediaCatalogVersion){
        const inventory=p.quota.inventory.slice();
        directoryUpgrades.push(addRouterMedia(p,inventory).then(()=>{
          const latest=providerManager.getProvider(p.id);
          if(latest.quota.namesVersion!==3)providerManager.updateProvider(p.id,{quota:{...latest.quota,inventory,mediaCatalogVersion:1}});
        }).catch(()=>{}));
      }
    }
  }
  const extensionRegistry = new ExtensionRegistry(db, BUILTIN_SKILLS_DIR);
  const sshManager = new RemoteHostManager(db, PROJECT_ROOT);
  const evidenceGraph = new EvidenceGraph(db);
  const externalAI = new ExternalAIBridge(db);
  const analytics = new AnalyticsAndProfile(db);
  const quotas = new AccountQuotas(db,providerManager);
  const githubSync = new GitHubSync();
  const agentEngine = new ResearchAgentEngine({
    db, dataDir, providerManager, extensionRegistry, sshManager, evidenceGraph, analytics, broadcastEvent
  });

  // 后台异步做一次初始环境体检，不阻塞主界面
  let cachedEnvReport = runLocalEnvironmentCheck();
  let macOnlineState = true;

  const effectiveAuthToken = authToken || (() => {
    const tokenFile = path.join(dataDir, '.auth_token');
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
    const generated = crypto.randomBytes(18).toString('hex');
    fs.writeFileSync(tokenFile, generated, { mode: 0o600 });
    return generated;
  })();

  function sendJson(res, status, data) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Workbench-Token',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    });
    res.end(JSON.stringify(data));
  }

  async function readJsonBody(req) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) throw new Error('请求超过 4 MiB');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return raw ? JSON.parse(raw) : {};
  }

  function isAuthorized(req, urlObj) {
    // 静态页面、健康检查、公开分享主页允许匿名访问；API 校验认证令牌（本机环回或带正确 Token）
    if (urlObj.pathname === '/api/health' || urlObj.pathname.startsWith('/api/public/profile/')) return true;
    if (!urlObj.pathname.startsWith('/api/')) return true;
    const headerToken = req.headers['x-workbench-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const queryToken = urlObj.searchParams.get('token') || '';
    if (headerToken === effectiveAuthToken || queryToken === effectiveAuthToken) return true;
    // 允许本机环回（Mac 原生客户端或 SSH 隧道本机端）直接访问
    const remote = req.socket.remoteAddress || '';
    if (['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) && ['127.0.0.1', 'localhost', '[::1]'].includes(urlObj.hostname)) return true;
    return false;
  }

  const handler = async (req, res) => {
    const origin = req.headers.origin;
    if (origin && origin !== 'http://' + req.headers.host && origin !== 'https://' + req.headers.host) {
      return sendJson(res, 403, { error: '请从工作台页面访问' });
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Workbench-Token',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
      });
      res.end();
      return;
    }

    const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    if (!isAuthorized(req, urlObj)) {
      return sendJson(res, 401, { error: '未授权访问：请提供有效的 X-Workbench-Token 或通过受保护 SSH 隧道访问。' });
    }

    try {
      // --- 健康检查 & 系统元信息 ---
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          macOnline: macOnlineState,
          reconciledRunsOnStartup: reconciledRuns,
          promptRegistryVersion: PROMPT_REGISTRY_VERSION,
          now: nowIso()
        });
      }

      if (pathname === '/api/updates/check' && req.method === 'GET') {
        const result = await checkUpdate(urlObj.searchParams.get('version') ?? APP_VERSION);
        res.setHeader('Cache-Control', 'no-store');
        return sendJson(res, result.status, result.body);
      }

      if (pathname === '/api/mac-status' && req.method === 'POST') {
        const body = await readJsonBody(req);
        macOnlineState = Boolean(body.online);
        broadcastEvent({ type: 'mac_status_changed', online: macOnlineState });
        return sendJson(res, 200, { macOnline: macOnlineState });
      }

      // --- SSE 实时事件流 ---
      if (pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*'
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', ts: nowIso() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // --- 启动环境体检 ---
      if (pathname === '/api/env/doctor' && req.method === 'GET') {
        const only=urlObj.searchParams.get('item');
        if(only){const report=runLocalEnvironmentCheck(only);if(!report.items.length)return sendJson(res,404,{error:'未知依赖'});return sendJson(res,200,report.items[0]);}
        if (urlObj.searchParams.get('refresh') === '1') {
          cachedEnvReport = runLocalEnvironmentCheck();
        }
        return sendJson(res, 200, cachedEnvReport);
      }

      if (pathname === '/api/env/stage-readiness' && req.method === 'GET') {
        const stageKey = urlObj.searchParams.get('stageKey') || '01_topic';
        return sendJson(res, 200, checkStageReadiness(cachedEnvReport, stageKey));
      }

      // --- 工作流定义与三层提示词 ---
      if (pathname === '/api/workflow/stages' && req.method === 'GET') {
        return sendJson(res, 200, { stages: WORKFLOW_STAGES, prompts: { version: PROMPT_REGISTRY_VERSION, global: GLOBAL_PROMPT, stages: STAGE_PROMPTS } });
      }

      // --- 模型供应商与本机 Codex 发现 ---
      if (pathname === '/api/local/model-connection' && req.method === 'POST') {
        if (!process.env.WORKBENCH_DESKTOP_SESSION || req.headers['x-workbench-desktop'] !== process.env.WORKBENCH_DESKTOP_SESSION)
          return sendJson(res, 403, {error:'请在运行本机服务的 Mac 应用中配置'});
        const {id,key} = await readJsonBody(req);
        if (typeof key !== 'string' || !key.trim()) return sendJson(res,400,{error:'请输入 API 密钥'});
        const count = await providerManager.refreshModels(id,key.trim());
        return sendJson(res,200,{ok:true,count});
      }
      if (/^\/api\/providers\/[^/]+\/refresh-models$/.test(pathname) && req.method === 'POST') {
        return sendJson(res,200,{count:await providerManager.refreshModels(pathname.split('/')[3])});
      }
      if (pathname === '/api/providers/compatible' && req.method === 'POST') {
        const {name,baseURL} = await readJsonBody(req);
        return sendJson(res,201,{provider:providerManager.addCompatible(name,baseURL)});
      }
      if (pathname === '/api/providers' && req.method === 'GET') {
        return sendJson(res,200,{providers:providerManager.listProviders().map(p=>{
          const media=new Set((p.quota?.inventory || []).filter(m=>generationKind(p,m)).map(m=>m.id));
          return {...p,models:p.models.filter(m=>!media.has(m.id)).map(m=>({...m,efforts:effortChoices(p,m)}))};
        })});
      }
      if (pathname === '/api/providers' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { provider: providerManager.createProvider(body) });
      }
      if (pathname === '/api/providers/codex/discover' && req.method === 'POST') {
        const discovery = providerManager.refreshCodexDiscovery();
        return sendJson(res, 200, { discovery, providers: providerManager.listProviders() });
      }
      if (pathname.startsWith('/api/providers/') && req.method === 'PATCH') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, { provider: providerManager.updateProvider(id, body) });
      }

      if (pathname === '/api/media' && req.method==='POST') {
        const body=await readJsonBody(req),result=await mediaRequest(providerManager,db.db,dataDir,body);
        if(result.job && !body.job && body.saveHistory)Object.assign(result,sessions(dataDir).append(body.session,body.prompt,'视频已排队'));
        if(result.file && body.saveHistory)Object.assign(result,sessions(dataDir).append(body.session,body.prompt||'视频生成','生成文件：'+result.file));
        return sendJson(res,200,result);
      }
      if (pathname==='/api/model-favorites' && ['GET','PUT'].includes(req.method)){
        if(req.method==='PUT'){
          const {provider,model,selected}=await readJsonBody(req);
          if(typeof provider!=='string'||typeof model!=='string'||typeof selected!=='boolean')return sendJson(res,400,{error:'收藏参数无效'});
          if(selected){
            const p=providerManager.getProvider(provider);
            if(!p || ![...(p.quota?.inventory||[]),...p.models].some(m=>m.id===model))return sendJson(res,400,{error:'模型目录已更新，请刷新'});
            db.db.prepare('INSERT OR IGNORE INTO favorite_models VALUES (?,?)').run(provider,model);
          }else db.db.prepare('DELETE FROM favorite_models WHERE provider=? AND model=?').run(provider,model);
        }
        return sendJson(res,200,{ids:db.db.prepare("SELECT provider||'/'||model AS id FROM favorite_models ORDER BY provider,model").all().map(r=>r.id)});
      }
      if(pathname==='/api/setup' && ['GET','PUT'].includes(req.method)){
        if(req.method==='PUT'){
          const {prompt}=await readJsonBody(req);
          if(typeof prompt!=='string'||prompt.length>8000)return sendJson(res,400,{error:'自定义提示词最多 8000 字符'});
          db.db.prepare("INSERT OR REPLACE INTO workbench_preferences VALUES ('systemPrompt',?)").run(prompt);
        }
        return sendJson(res,200,{prompt:db.db.prepare("SELECT value FROM workbench_preferences WHERE name='systemPrompt'").get()?.value||'',skills:extensionRegistry.curated()});
      }
      if(pathname==='/api/setup/install' && req.method==='POST'){
        const {slug}=await readJsonBody(req);return sendJson(res,200,extensionRegistry.installCurated(slug));
      }
      if (pathname === '/api/model-prices' && req.method==='GET') {await Promise.all(directoryUpgrades);return sendJson(res,200,{rows:providerManager.listProviders().flatMap(priceDirectory)});}
      if (pathname === '/api/recommend' && req.method==='POST') return sendJson(res,200,{rows:await advise(providerManager,await readJsonBody(req),analytics)});
      if(pathname==='/api/assistant/history' && req.method==='GET'){
        const store=sessions(dataDir),id=urlObj.searchParams.get('id');
        return sendJson(res,200,id?{history:store.read(id)}:{sessions:store.list()});
      }
      if (pathname === '/api/assistant' && req.method==='POST') {
        const body=await readJsonBody(req);
        const p=providerManager.listProviders().find(x=>x.id===body.provider && x.enabled && x.models.some(m=>m.id===body.model));
        if(!p)throw Error('请选择已连接的模型');
        const effort=body.reasoningEffort || '';
        if(effort && !effortChoices(p,p.models.find(m=>m.id===body.model)).includes(effort))return sendJson(res,400,{error:'该模型不支持所选思考程度'});
        const store=sessions(dataDir), question=String(body.prompt||'');
        const prior=body.session?store.read(body.session):[];
        body.prompt=[...prior.slice(-32),question].join('\n').slice(-120000);
        const visual=body.images||[];
        if(!Array.isArray(visual)||visual.length>6||visual.some(x=>typeof x!=='string'||!/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(x)))throw Error('图片格式无效');
        if(visual.length && (p.channel_type!=='api_key'||p.vendor==='Anthropic'))throw Error('图像输入需要支持视觉的兼容 API 模型');
        let context='';
        if(body.project){
          const project=agentEngine.getProject(String(body.project));
          if(project)context=JSON.stringify({title:project.title,direction:project.direction,stages:project.stages.map(s=>({stage:s.stage_key,status:s.status})),runs:project.runs.slice(0,10).map(r=>({stage:r.stage_key,status:r.status,model:r.model_id}))});
        }
        const assistantDir=path.join(dataDir,'assistant');
        fs.mkdirSync(assistantDir,{recursive:true});
        const result=await executeModelCall({provider:p,localKey:providerManager.localKey(p),modelId:body.model,reasoningEffort:effort,workspacePath:assistantDir,
          systemPrompt:'作为本地研究助理，分解任务，基于工作区证据回答并标注尚未验证的步骤。\n'+(db.db.prepare("SELECT value FROM workbench_preferences WHERE name='systemPrompt'").get()?.value||''),
          userPrompt:visual.length?[{type:'text',text:String(body.prompt)+'\n'+context},...visual.map(url=>({type:'image_url',image_url:{url}}))]:String(body.prompt)+'\n'+context});
        analytics.recordUsageEvent({providerId:p.id,modelId:body.model,reasoningEffort:effort,channelType:p.channel_type,...result.usage,usageSource:result.usageSource,durationMs:result.durationMs,costUsd:result.costUsd});
        return sendJson(res,200,{text:result.text,...store.append(body.session,question,result.text)});
      }
      const artifactRoute = pathname.match(/^\/api\/projects\/([^/]+)\/candidates\/([^/]+)\/artifacts\/(\d+)$/);
      if (artifactRoute && req.method === 'GET') {
        const [, projectId, candidateId, index] = artifactRoute;
        const row = db.db.prepare('SELECT p.workspace_path, c.artifacts_json FROM projects p JOIN candidates c ON c.project_id = p.id WHERE p.id = ? AND c.id = ?').get(projectId, candidateId);
        const artifact = row && JSON.parse(row.artifacts_json)[Number(index)];
        if (!artifact) return sendJson(res, 404, {error:'产物不存在'});
        const root = fs.realpathSync(row.workspace_path);
        const file = fs.realpathSync(path.resolve(root, artifact.path));
        if (!file.startsWith(root + path.sep) || fs.statSync(file).size > 4 * 1024 * 1024) return sendJson(res, 400, {error:'无法在此预览该文件'});
        return sendJson(res, 200, {name:path.basename(file), content:fs.readFileSync(file,'utf8')});
      }
      const runRoute = pathname.match(/^\/api\/projects\/([^/]+)\/runs\/([^/]+)\/(log|cancel)$/);
      if (runRoute) {
        const [, projectId, runId, command] = runRoute;
        if (command === 'cancel' && req.method === 'POST') {
          const result = agentEngine.cancelRun(projectId, runId);
          return sendJson(res, result.ok ? 200 : 409, result);
        }
        if (command === 'log' && req.method === 'GET') {
          const run = db.db.prepare('SELECT log_path, status FROM runs WHERE project_id = ? AND id = ?').get(projectId, runId);
          if (!run) return sendJson(res, 404, { error:'运行不存在' });
          const content = fs.existsSync(run.log_path) ? fs.readFileSync(run.log_path,'utf8').slice(-100000) : '等待执行器输出日志';
          return sendJson(res, 200, { content, status: run.status });
        }
      }
      const materialRoute = pathname.match(/^\/api\/projects\/([^/]+)\/materials(?:\/([^/]+))?$/);
      if (materialRoute) {
        const [, projectId, materialId] = materialRoute;
        if (!db.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) return sendJson(res, 404, { error: '课题不存在' });
        if (req.method === 'POST' && !materialId) {
          const { name, content } = await readJsonBody(req);
          if (typeof name !== 'string' || !name.trim() || name.length > 255 || typeof content !== 'string' || !content.trim() || content.includes('\0') || content.length > 180000) return sendJson(res, 400, { error: '请选择不超过 18 万字符的 UTF-8 文本文件' });
          const id = crypto.randomUUID();
          db.db.prepare('INSERT INTO materials VALUES (?, ?, ?, ?, ?)').run(id, projectId, name, content, nowIso());
          return sendJson(res, 201, { id, name });
        }
        if (req.method === 'GET' && materialId) {
          const file = db.db.prepare('SELECT id, name, content FROM materials WHERE project_id = ? AND id = ?').get(projectId, materialId);
          return sendJson(res, file ? 200 : 404, file || { error: '材料不存在' });
        }
      }

      if(/^\/api\/projects\/[^/]+\/plan$/.test(pathname) && req.method==='POST'){
        const project=agentEngine.getProject(pathname.split('/')[3]);
        if(!project)return sendJson(res,404,{error:'课题不存在'});
        const body=await readJsonBody(req);
        return sendJson(res,200,await analyzePlan(agentEngine,project,body.provider,body.model));
      }
      // --- 课题与阶段执行/审核/退回/快照 ---
      if (pathname === '/api/projects' && req.method === 'GET') {
        return sendJson(res, 200, { projects: agentEngine.listProjects() });
      }
      if (pathname === '/api/projects' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, agentEngine.createProject({...body,mode:"local",activeServerId:""}));
      }
      if (pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        const project = agentEngine.getProject(id);
        if (!project) return sendJson(res, 404, { error: '课题不存在' });
        const consistency = auditWorkspaceConsistency(project.workspace_path, project.candidates);
        return sendJson(res, 200, { project:{...project,plan:readPlan(db.db,project)}, consistency });
      }
      if (/^\/api\/projects\/[^/]+\/research-path$/.test(pathname) && req.method === 'PUT') {
        const id = pathname.split('/')[3];
        const {path} = await readJsonBody(req);
        if (!db.db.prepare('SELECT id FROM projects WHERE id=?').get(id)) return sendJson(res,404,{error:'课题不存在'});
        agentEngine.setResearchPath(id,path);
        return sendJson(res,200,{ok:true});
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/run$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const result = await agentEngine.runStage({ ...body, agentHost:"local_mac", executionLocation:"local_mac", projectId: id, macOnline: macOnlineState });
        return sendJson(res, result.ok ? 200 : 409, result);
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/approve$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        const result = await agentEngine.approveCandidate({ projectId: id, ...body });
        return sendJson(res, result.ok ? 200 : 409, result);
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/rollback$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, agentEngine.rollbackToStage({ projectId: id, ...body }));
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/snapshot$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, agentEngine.createSubmissionSnapshot({ projectId: id, ...body }));
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/candidate-content$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        const candId = urlObj.searchParams.get('candidateId');
        const cand = db.db.prepare('SELECT * FROM candidates WHERE id = ? AND project_id = ?').get(candId, id);
        if (!cand) return sendJson(res, 404, { error: '候选版本不存在' });
        const markdown = fs.existsSync(cand.handoff_md_path) ? fs.readFileSync(cand.handoff_md_path, 'utf8') : '文件缺失';
        const manifest = fs.existsSync(cand.manifest_path) ? JSON.parse(fs.readFileSync(cand.manifest_path, 'utf8')) : null;
        return sendJson(res, 200, { candidate: cand, markdown, manifest });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/git$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        const proj = db.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
        if (!proj) return sendJson(res, 404, { error: '课题不存在' });
        const git = new ProjectGitManager(proj.git_repo_path);
        return sendJson(res, 200, {
          branch: git.getCurrentBranch(),
          head: git.getHeadCommit(),
          dirtyFiles: git.getDirtyFiles(),
          log: git.listLog(20),
          pushSafetyScan: githubSync.scanBeforePush(proj.git_repo_path)
        });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/github\/push$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const proj = db.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
        if (!proj) return sendJson(res, 404, { error: '课题不存在' });
        const body = await readJsonBody(req);
        return sendJson(res, 200, await githubSync.pushProject(proj.git_repo_path, body));
      }

      // --- 双向论文证据链 ---
      if (pathname.match(/^\/api\/projects\/[^/]+\/evidence$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        return sendJson(res, 200, { links: evidenceGraph.listProjectLinks(id) });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/evidence$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 201, { link: evidenceGraph.addLink({ projectId: id, ...body }) });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/evidence\/trace-back$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        const targetId = urlObj.searchParams.get('targetId') || '';
        return sendJson(res, 200, evidenceGraph.traceBackward(id, targetId));
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/evidence\/impact$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, evidenceGraph.traceForwardImpact(id, body.sourceId, { markStale: Boolean(body.markStale) }));
      }

      // --- 问其他 AI ---
      if (pathname.match(/^\/api\/projects\/[^/]+\/external-ai\/draft$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const proj = db.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
        if (!proj) return sendJson(res, 404, { error: '课题不存在' });
        const body = await readJsonBody(req);
        return sendJson(res, 201, { session: externalAI.draftPrompt({ ...body, project: proj }) });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/external-ai\/[^/]+\/response$/) && req.method === 'POST') {
        const parts = pathname.split('/');
        const proj = db.db.prepare('SELECT * FROM projects WHERE id = ?').get(parts[3]);
        const body = await readJsonBody(req);
        if (!proj || externalAI.getSession(parts[5])?.project_id !== proj.id) return sendJson(res,404,{error:"当前课题中没有这条咨询"});
        return sendJson(res, 200, { session: externalAI.recordResponse(parts[5], { ...body, workspacePath: proj?.workspace_path || '' }) });
      }
      if (pathname.match(/^\/api\/projects\/[^/]+\/external-ai$/) && req.method === 'GET') {
        const id = pathname.split('/')[3];
        return sendJson(res, 200, { sessions: externalAI.listSessions(id, urlObj.searchParams.get('stageKey') || '') });
      }

      // --- 扩展中心（MCP / Skill / 插件 CLI + 精选热门 Skill 目录）---
      if (pathname === '/api/extensions' && req.method === 'GET') {
        const viewer = urlObj.searchParams.get('viewer') || 'local_mac';
        return sendJson(res, 200, {
          extensions: extensionRegistry.listExtensions({ viewerMachine: viewer, macOnline: macOnlineState }),
          popularCatalog: extensionRegistry.listPopularCatalog()
        });
      }
      if (pathname === '/api/extensions/preview' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, extensionRegistry.previewExtension(body));
      }
      if (pathname === '/api/extensions' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, { extension: extensionRegistry.installExtension(body) });
      }
      if (pathname.match(/^\/api\/extensions\/[^/]+\/invoke$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, await extensionRegistry.testOrInvokeExtension(id, body));
      }
      if (pathname.match(/^\/api\/extensions\/[^/]+\/pin$/) && req.method === 'POST') {
        const id = pathname.split('/')[3];
        const body = await readJsonBody(req);
        return sendJson(res, 200, { extension: extensionRegistry.pinVersion(id, body.version) });
      }
      if (pathname.match(/^\/api\/extensions\/[^/]+$/) && req.method === 'DELETE') {
        const id = pathname.split('/')[3];
        return sendJson(res, 200, extensionRegistry.uninstallExtension(id));
      }

      // --- 个人科研主页与统计 ---
      if (pathname === '/api/analytics/model-usage' && req.method === 'GET') {
        return sendJson(res,200,readLedger(db.db,Object.fromEntries(urlObj.searchParams)));
      }
      if (pathname === '/api/analytics/account-quotas' && req.method === 'GET') {
        return sendJson(res,200,await quotas.read());
      }
      if (pathname === '/api/analytics/dashboard' && req.method === 'GET') {
        return sendJson(res, 200, analytics.getDashboard({
          projectId: urlObj.searchParams.get('projectId') || '',
          includeDemo: urlObj.searchParams.get('includeDemo') === '1'
        }));
      }
      if (pathname === '/api/analytics/day' && req.method === 'GET') {
        const date = urlObj.searchParams.get('date') || nowIso().slice(0, 10);
        return sendJson(res, 200, analytics.getDayDetails(date));
      }
      if (pathname === '/api/profile' && req.method === 'GET') {
        return sendJson(res, 200, { profile: analytics.getProfile() });
      }
      if (pathname === '/api/profile' && req.method === 'PUT') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { profile: analytics.updateProfile(body) });
      }
      if (pathname === '/api/profile/share' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { profile: analytics.setShareState(body) });
      }
      if (pathname.startsWith('/api/public/profile/') && req.method === 'GET') {
        const token = pathname.split('/')[4];
        const view = analytics.getPublicSharedView(token);
        if (!view) return sendJson(res, 404, { error: '分享链接不存在或已撤销' });
        return sendJson(res, 200, view);
      }

      // --- 托管 Web 工作台静态资源 ---
      const reqRel = pathname === '/' ? '/index.html' : pathname;
      const safeFile = path.normalize(path.join(WEB_DIR, reqRel));
      if (safeFile.startsWith(WEB_DIR) && fs.existsSync(safeFile) && fs.statSync(safeFile).isFile()) {
        const ext = path.extname(safeFile);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(safeFile).pipe(res);
        return;
      }

      return sendJson(res, 404, { error: `未找到路径: ${pathname}` });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  };

  const tlsCert = process.env.WORKBENCH_TLS_CERT;
  const tlsKey = process.env.WORKBENCH_TLS_KEY;
  const server = (tlsCert && tlsKey && fs.existsSync(tlsCert) && fs.existsSync(tlsKey))
    ? https.createServer({ cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) }, handler)
    : http.createServer(handler);

  return {
    server,
    db,
    agentEngine,
    providerManager,
    extensionRegistry,
    sshManager,
    evidenceGraph,
    externalAI,
    analytics,
    authToken: effectiveAuthToken,
    start: () => new Promise((resolve) => {
      server.listen(port, host, () => {
        const addr = server.address();
        resolve({ host: addr.address, port: addr.port, authToken: effectiveAuthToken });
      });
    }),
    stop: () => new Promise((resolve) => {
      for (const s of sseClients) try { s.end(); } catch { /* ignore */ }
      server.close(() => {
        db.close();
        resolve();
      });
    })
  };
}

// 直接运行 `node src/index.mjs` 时启动服务
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const instance = createWorkbenchServer();
  instance.start().then(({ host, port }) => {
    if (process.env.WORKBENCH_PARENT_PID) {
      const parent = Number(process.env.WORKBENCH_PARENT_PID);
      setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 2000).unref();
    }
    console.log(`[Research Workbench Server] 已启动: http://${host}:${port}`);
    console.log(`[Research Workbench Server] Web 工作台可直接访问上述地址；跨端访问请通过受保护 SSH 隧道或 HTTPS 反向代理。`);
  });
}
