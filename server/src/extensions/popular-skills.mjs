import fs from 'node:fs';
import path from 'node:path';

/**
 * 精选高星且符合 agentskills.io 规范的开源科研与通用 Agent Skills 仓库目录
 * 支持用户预览清单后一键从 Git 仓库导入、固定版本、查看升级差异与回滚。
 */
export const POPULAR_SKILL_CATALOG = [
  {
    catalogId: 'aris-suite',
    name: '自动研究技能集（ARIS）',
    repoUrl: 'https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep',
    starsApprox: '19.5k+',
    license: 'MIT',
    hostCompat: ['codex', 'claude-code', 'openclaw', 'generic-llm'],
    stages: ['01_topic', '02_lit_search', '04_innovation', '05_experiment', '08_writing', '09_submission'],
    subpath: 'skills',
    description: '轻量级纯 Markdown 科研技能集，覆盖文献检索（research-lit / arxiv）、假设发现、跨模型评审循环、实验自动化与论文插图。'
  },
  {
    catalogId: 'anthropics-official-skills',
    name: '文档与办公技能集（Anthropic）',
    repoUrl: 'https://github.com/anthropics/skills',
    starsApprox: '200k+',
    license: 'Apache-2.0 / Source-Available',
    hostCompat: ['claude-code', 'codex', 'generic-llm'],
    stages: ['07_synthesize', '08_writing'],
    subpath: 'skills',
    description: '官方标准 SKILL.md 技能仓库，包含文档处理、PDF/表格/演示生成与 skill-creator 等高复用能力。'
  },
  {
    catalogId: 'academic-research-skills-codex',
    name: 'Codex 学术研究技能',
    repoUrl: 'https://github.com/Imbad0202/academic-research-skills-codex',
    starsApprox: '15k+',
    license: 'MIT',
    hostCompat: ['codex', 'generic-llm'],
    stages: ['01_topic', '02_lit_search', '03_lit_read', '04_innovation', '08_writing'],
    subpath: 'skills',
    description: '专为 Codex 路由适配的学术科研技能套件，覆盖选题、系统文献综述、实验设计与学术写作。'
  },
  {
    catalogId: 'research-paper-writing-skills',
    name: '科研论文写作指南',
    repoUrl: 'https://github.com/Master-cai/Research-Paper-Writing-Skills',
    starsApprox: '8.5k+',
    license: 'MIT',
    hostCompat: ['codex', 'claude-code', 'generic-llm'],
    stages: ['08_writing', '09_submission'],
    subpath: '.',
    description: '高星论文写作技能库，提供分章节（Abstract/Intro/Method/Experiments）写作规范与审稿自检参考。'
  },
  {
    catalogId: 'k-dense-scientific-skills',
    name: '科学计算与分析技能',
    repoUrl: 'https://github.com/K-Dense-AI/scientific-agent-skills',
    starsApprox: '高活跃科学计算社区',
    license: 'MIT',
    hostCompat: ['codex', 'claude-code', 'generic-llm'],
    stages: ['02_lit_search', '03_lit_read', '05_experiment', '06_verify', '07_synthesize'],
    subpath: '.',
    description: '包含 177 个跨学科科研技能，覆盖多学术数据库检索、统计分析、科学绘图与可复现流程，每周自动安全扫描。'
  },
  {
    catalogId: 'orchestra-ai-research-skills',
    name: '人工智能实验技能库',
    repoUrl: 'https://github.com/Orchestra-Research/AI-Research-SKILLs',
    starsApprox: 'AI 科研社区热门',
    license: 'MIT',
    hostCompat: ['codex', 'claude-code', 'generic-llm'],
    stages: ['01_topic', '04_innovation', '05_experiment', '06_verify'],
    subpath: '.',
    description: '面向人工智能与机器学习研究者的综合技能目录，覆盖训练调优、消融评测与科研工程。'
  },
  {
    catalogId: 'internscience-awesome-scientific-skills',
    name: '科研工具精选集',
    repoUrl: 'https://github.com/InternScience/Awesome-Scientific-Skills',
    starsApprox: '精选开源科研合集',
    license: 'Apache-2.0',
    hostCompat: ['codex', 'claude-code', 'generic-llm'],
    stages: ['02_lit_search', '03_lit_read', '08_writing'],
    subpath: '.',
    description: '注重可组合性的学术写作与科研工作流精选技能集合，强调检索输出与分析输入的无缝衔接。'
  },
  {
    catalogId: 'luwill-research-skills',
    name: '研究方案与论文评议',
    repoUrl: 'https://github.com/luwill/research-skills',
    starsApprox: '科研工作流常用',
    license: 'MIT',
    hostCompat: ['codex', 'claude-code', 'generic-llm'],
    stages: ['01_topic', '04_innovation', '08_writing'],
    subpath: '.',
    description: '常用科研技能集合，涵盖研究计划书（Proposal）、项目契约与科研流程审计。'
  }
];

/**
 * 解析符合 agentskills.io 规范的 SKILL.md 文件（YAML frontmatter + Markdown 正文）
 */
export function parseSkillMd(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    throw new Error(`SKILL.md 缺少合法的 YAML frontmatter: ${filePath}`);
  }
  const frontmatterRaw = match[1];
  const body = match[2].trim();
  const meta = {};
  for (const line of frontmatterRaw.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) {
      meta[kv[1].trim()] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  if (!meta.name || !meta.description) {
    throw new Error(`SKILL.md frontmatter 必须包含 name 和 description 字段: ${filePath}`);
  }
  const dir = path.dirname(filePath);
  const subdirs = ['scripts', 'references', 'assets'].filter((d) => fs.existsSync(path.join(dir, d)));
  return {
    name: meta.name,
    description: meta.description,
    version: meta.version || '1.0.0',
    compatibility: meta.compatibility || 'codex,claude-code,generic-llm',
    license: meta.license || 'MIT',
    instructions: body,
    dir,
    bundledDirs: subdirs
  };
}
