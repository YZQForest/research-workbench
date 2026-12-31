import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { nowIso } from '../db.mjs';
import { discoverLocalCodex } from '../providers/codex-discovery.mjs';

function probeCommand(cmd, versionArgs = ['--version']) {
  let foundPath = null;
  try {
    foundPath = execFileSync('which', [cmd], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.HOME}/.local/bin:${process.env.PATH || ''}` },
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    foundPath = null;
  }

  if (!foundPath || !fs.existsSync(foundPath)) {
    return { installed: false, executable: false, path: null, version: null };
  }

  try {
    const version = execFileSync(foundPath, versionArgs, {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim().split('\n')[0];
    return { installed: true, executable: true, path: foundPath, version };
  } catch {
    return { installed: true, executable: false, path: foundPath, version: '无法执行' };
  }
}

/**
 * 启动环境后台检查（参考 MathModel 体验）：
 * 仅检测与诊断，绝不在后台擅自安装或升级任何软件。
 * 区分基础依赖与阶段专属依赖：缺 LaTeX 不影响文献检索/精读阶段。
 */
export function runLocalEnvironmentCheck(only) {
  const checkedAt = nowIso();
  const codexInfo = !only || only==='codex' ? discoverLocalCodex() : {};

  const definitions = [
    {
      id: 'git',
      name: 'Git',
      tier: 'core',
      purpose: '课题版本控制、分支对比与不可变投稿快照',
      affectedStages: ['all'],
      probe: () => probeCommand('git'),
      fixPlan: 'xcode-select --install 或 brew install git'
    },
    {
      id: 'python3',
      name: 'Python 3',
      tier: 'core',
      purpose: '运行本地评测脚本、数据聚合与科研绘图',
      affectedStages: ['05_experiment', '06_verify', '07_synthesize'],
      probe: () => probeCommand('python3'),
      fixPlan: 'brew install python'
    },
    {
      id: 'uv',
      name: 'uv (Python 环境管理)',
      tier: 'core',
      purpose: '快速创建隔离 Python 实验环境与依赖复现',
      affectedStages: ['05_experiment', '06_verify'],
      probe: () => probeCommand('uv'),
      fixPlan: 'brew install uv'
    },
    {
      id: 'node',
      name: 'Node.js',
      tier: 'core',
      purpose: '运行自托管工作台核心服务与 MCP 工具',
      affectedStages: ['all'],
      probe: () => ({installed:true,executable:true,path:process.execPath,version:process.version}),
      fixPlan: 'brew install node'
    },
    {
      id: 'codex',
      name: 'Codex CLI（本机订阅宿主）',
      tier: 'core',
      purpose: '调用本机已登录的 ChatGPT Plus 订阅执行主 Agent 与编码任务',
      affectedStages: ['01_topic', '05_experiment', '08_writing'],
      probe: () => ({
        installed: codexInfo.found,
        executable: codexInfo.found,
        authenticated: codexInfo.authenticated,
        path: codexInfo.binaryPath,
        version: codexInfo.version,
        diagnostic: codexInfo.note
      }),
      fixPlan: 'npm install -g @openai/codex && codex login'
    },
    {
      id: 'gh',
      name: 'GitHub CLI (gh)',
      tier: 'stage',
      purpose: 'GitHub 仓库授权、选择、推送与创建 PR',
      affectedStages: ['09_submission'],
      probe: () => probeCommand('gh'),
      fixPlan: 'brew install gh && gh auth login'
    },
    {
      id: 'docker',
      name: 'Docker / 容器隔离',
      tier: 'stage',
      purpose: '可选隔离实验运行环境',
      affectedStages: ['05_experiment'],
      probe: () => probeCommand('docker'),
      fixPlan: 'brew install --cask docker'
    },
    {
      id: 'latex',
      name: 'LaTeX (latexmk / pdflatex)',
      tier: 'stage',
      purpose: '按目标会刊模板本地编译论文 PDF（缺失时不影响文献检索，可改用 Overleaf 交接）',
      affectedStages: ['08_writing'],
      probe: () => {
        const l = probeCommand('latexmk');
        return l.installed ? l : probeCommand('pdflatex');
      },
      fixPlan: 'brew install --cask mactex-no-gui（或改用 Overleaf 文件交接）'
    },
    {
      id: 'mlflow',
      name: 'MLflow',
      tier: 'stage',
      purpose: '结构化实验指标追踪与对比',
      affectedStages: ['05_experiment', '07_synthesize'],
      probe: () => probeCommand('mlflow'),
      fixPlan: 'uv tool install mlflow 或 pip3 install mlflow'
    }
  ];

  definitions.push({id:'ffmpeg',name:'FFmpeg',tier:'stage',purpose:'视频抽帧与转码脚本',affectedStages:['05_experiment'],probe:()=>probeCommand('ffmpeg',['-version']),fixPlan:'brew install ffmpeg'});
  const items = definitions.filter(def=>!only||only===def.id).map((def) => {
    const res = def.probe();
    const installed = Boolean(res.installed);
    const executable = Boolean(res.executable);
    const authenticated = res.authenticated !== undefined ? Boolean(res.authenticated) : installed;
    let status = 'ready';
    if (!installed || !executable) status = 'needs_config';
    else if (def.id === 'codex' && !authenticated) status = 'needs_auth';

    return {
      id: def.id,
      name: def.name,
      tier: def.tier,
      targetMachine: 'local_mac',
      purpose: def.purpose,
      affectedStages: def.affectedStages,
      installed,
      executable,
      authenticated,
      meetsStageRequirement: status === 'ready',
      status,
      path: res.path || '未检测到',
      version: res.version || '—',
      diagnostic: res.diagnostic || (status === 'ready' ? '运行正常' : `未就绪，受影响阶段：${def.affectedStages.join(', ')}`),
      fixPlan: def.fixPlan,
      checkedAt
    };
  });

  return {
    targetMachine: 'local_mac',
    checkedAt,
    overallStatus: items.filter((i) => i.tier === 'core' && i.id !== 'codex' && i.id !== 'uv').every((i) => i.status === 'ready')
      ? 'ready'
      : 'needs_config',
    items
  };
}

/**
 * 判断某阶段在当前环境检查结果下是否被阻塞。
 * 例如：缺少 LaTeX 绝不阻塞 02_lit_search / 03_lit_read。
 */
export function checkStageReadiness(envReport, stageKey) {
  const blockers = envReport.items.filter((item) => {
    if (item.status === 'ready') return false;
    if (item.id === 'latex' && stageKey !== '08_writing') return false;
    if (item.id === 'ffmpeg' || item.id === 'docker' || item.id === 'mlflow' || item.id === 'gh' || item.id === 'codex' || item.id === 'uv') {
      return false; // 可选增强项，有替代路径，不硬阻塞
    }
    return item.affectedStages.includes('all') || item.affectedStages.includes(stageKey);
  });
  return {
    stageKey,
    ready: blockers.length === 0,
    blockers
  };
}
