import { stageDesk } from './stage-actions.mjs';
/**
 * 内置完整九阶段科研工作流定义
 * 每个阶段均明确：所需输入、默认与可选工具、调用方式、产物、审核点、失败恢复路径及下游依赖关系
 */
export const WORKFLOW_STAGES = [
  {
    key: '01_topic',
    order: 1,
    name: '选题',
    shortName: '1 选题',
    defaultTools: ['codex_aris', 'venue_recent_scan'],
    optionalTools: ['autoresearchclaw', 'dblp_search'],
    requiredInputs: ['研究方向描述', '目标会刊/领域偏好（可选）', '算力与数据约束'],
    invocationMode: '主 Agent 结合 ARIS 选题 Skill 检索近期目标会刊工作并生成候选问题矩阵',
    deliverables: [
      '候选问题列表（含贡献大小、实验可做性、会刊匹配度）',
      '最接近的已有工作对比',
      '数据与算力可行性评估及主要不确定性'
    ],
    reviewCheckpoint: '用户基于贡献、可行性与会刊匹配度选定 1 个主研究问题并记录理由',
    failureRecovery: '若外部索引不可达，支持导入用户手工收集的近期论文列表，并注明尚未覆盖的检索范围',
    downstreamDependencies: ['02_lit_search', '04_innovation']
  },
  {
    key: '02_lit_search',
    order: 2,
    name: '找文献',
    shortName: '2 找文献',
    defaultTools: ['dblp_search', 'arxiv_search', 'zotero_bridge'],
    optionalTools: ['google_scholar_web', 'researchrabbit_web', 'elicit_web'],
    requiredInputs: ['已批准的选题文件（01_topic）', '检索关键词与年份范围'],
    invocationMode: '优先调用 DBLP / arXiv 正式公开接口获取带出处文献，同时支持导入 BibTeX/RIS 或网页导出文件并去重',
    deliverables: [
      '可追溯检索记录（日期、查询式、检索源、范围）',
      '去重后的候选文献列表（含原文链接与 BibTeX/RIS）',
      '入选/排除理由及明显研究空缺'
    ],
    reviewCheckpoint: '用户确认核心文献覆盖度与排除边界，补充遗漏关键论文',
    failureRecovery: '网络受限时可导入本地 .bib/.ris 文件直接完成解析、去重与交接文件生成',
    downstreamDependencies: ['03_lit_read', '04_innovation', '08_writing']
  },
  {
    key: '03_lit_read',
    order: 3,
    name: '看文献',
    shortName: '3 看文献',
    defaultTools: ['zotero_bridge', 'model_reader'],
    optionalTools: ['elicit_web', 'literature_synthesis_skill'],
    requiredInputs: ['已批准的去重文献库（02_lit_search）', 'PDF/批注文件或摘要元数据'],
    invocationMode: '读取 Zotero 批注与文献原文，由用户选定模型生成结构化方法/数据集/基线对比表',
    deliverables: [
      '方法、数据划分、指标、基线、局限与代码可用性对比表',
      '关联页码/表号/段落的关键证据索引（区分作者报告与本项目复现）'
    ],
    reviewCheckpoint: '核对关键基线指标出处与代码可复现性，标注待核实论断',
    failureRecovery: '缺少全文 PDF 时基于摘要与元数据生成初稿并显式标注「待补原文页码证据」',
    downstreamDependencies: ['04_innovation', '05_experiment', '08_writing']
  },
  {
    key: '04_innovation',
    order: 4,
    name: '找创新点',
    shortName: '4 找创新点',
    defaultTools: ['aris_hypothesis', 'cross_model_critic'],
    optionalTools: ['autoresearchclaw', 'ask_other_ai'],
    requiredInputs: ['已批准的文献精读表（03_lit_read）', '核心局限清单'],
    invocationMode: '由 ARIS 提出机制假设，再由另一模型或独立质疑工具进行反驳与证伪设计',
    deliverables: [
      '与最近似工作的精确差异说明',
      '核心机制假设及可区分不同解释的对照实验设计',
      '明确证伪条件（何种实验结果将推翻假设）与检索不确定性'
    ],
    reviewCheckpoint: '用户选定主创新假设与证伪标准，锁定进入实验验证的范围',
    failureRecovery: '若质疑阶段发现假设不成立，可退回 02/03 补查文献或生成新候选方案并行对照',
    downstreamDependencies: ['05_experiment', '06_verify', '08_writing']
  },
  {
    key: '05_experiment',
    order: 5,
    name: '设计并做实验',
    shortName: '5 设计并做实验',
    defaultTools: ['codex_aris', 'python_runner', 'git_tracker', 'mlflow_logger'],
    optionalTools: ['rd_agent', 'ssh_remote_gpu'],
    requiredInputs: ['已批准的创新点与实验设计（04_innovation）', '数据版本与划分配置', '预算与算力目标'],
    invocationMode: '先产出实验计划与最小可运行基线，经人工核对数据划分/指标/种子/预算后在本机或 SSH GPU 服务器运行',
    deliverables: [
      '可复现实验代码（Git 提交锚定）',
      '数据版本、划分规则、随机种子与环境快照',
      '真实运行日志、运行编号（Run ID）与原始指标 JSON/CSV'
    ],
    reviewCheckpoint: '大规模训练前核对数据划分与评测脚本；运行后核查产物真实性与指标完整性',
    failureRecovery: '远端作业断连保留 remote_job_id 供重连核验；失败尝试保留日志并创建父子关系重试',
    downstreamDependencies: ['06_verify', '07_synthesize', '08_writing']
  },
  {
    key: '06_verify',
    order: 6,
    name: '验证创新点',
    shortName: '6 验证创新点',
    defaultTools: ['unified_eval_script', 'ablation_suite', 'cross_model_critic'],
    optionalTools: ['experiment_repro_audit_skill', 'ask_other_ai'],
    requiredInputs: ['已批准的实验原始运行与指标（05_experiment）', '创新假设与证伪条件（04_innovation）'],
    invocationMode: '执行统一评测脚本、消融实验、多种子统计与失败案例剖析，并引入独立模型审查主张公平性',
    deliverables: [
      '主张-数据支持矩阵（效果量、标准差/波动区间）',
      '消融与边界/退化条件分析',
      '失败案例剖析与是否退回的建议'
    ],
    reviewCheckpoint: '判断证据是否足以支撑核心主张；不足时一键退回 04 创新点或 05 实验',
    failureRecovery: '若消融揭示数据泄漏或划分问题，标记受影响实验为待复核并从 05 分支重跑',
    downstreamDependencies: ['07_synthesize', '08_writing']
  },
  {
    key: '07_synthesize',
    order: 7,
    name: '整理实验',
    shortName: '7 整理实验',
    defaultTools: ['mlflow_logger', 'python_table_plotter'],
    optionalTools: ['matplotlib_script', 'custom_cli_script'],
    requiredInputs: ['已批准的验证结果与所有参与计算的 Run ID（05/06）'],
    invocationMode: '通过可重新执行的聚合与制图脚本，从原始运行记录直接生成主表、消融表、图件并写入双向证据链',
    deliverables: [
      '可重跑的制表/绘图脚本与命令记录',
      '主表、消融表（LaTeX/Markdown/CSV）与高清图表',
      '每个关键数字到原始 Run ID、数据划分与 Git 提交的双向映射'
    ],
    reviewCheckpoint: '核验表格数值与脚本复算结果一致，确认证据链无断链',
    failureRecovery: '上游实验重跑后自动将相关表格与图表标为「待复核」，一键重跑聚合脚本刷新',
    downstreamDependencies: ['08_writing', '09_submission']
  },
  {
    key: '08_writing',
    order: 8,
    name: '撰写与内审',
    shortName: '8 撰写与内审',
    defaultTools: ['codex_aris', 'zotero_bridge', 'overleaf_handoff'],
    optionalTools: ['modex_review', 'ask_other_ai'],
    requiredInputs: ['已批准的文献库、创新点、验证结论与可复算图表（02–07）'],
    invocationMode: '生成带证据锚点的 LaTeX/Markdown 稿件，按目标会刊模板尝试编译，并开展内部模拟审稿与修订',
    deliverables: [
      '可编辑论文稿件（含引用 BibTeX 与图表）',
      '内审意见清单与逐条修订记录',
      '编译产物或 Overleaf 可用交接包'
    ],
    reviewCheckpoint: '检查所有核心论断均有证据绑定、无未证实夸大，确认可投稿版本',
    failureRecovery: '本机无 LaTeX 时自动切换为 Overleaf 交接包导出，不阻塞写作与内审',
    downstreamDependencies: ['09_submission']
  },
  {
    key: '09_submission',
    order: 9,
    name: '投稿与返修',
    shortName: '9 投稿与返修',
    defaultTools: ['submission_snapshot', 'aris_rebuttal', 'rebuttal_evidence_tracer'],
    optionalTools: ['ask_other_ai', 'python_runner'],
    requiredInputs: ['已批准的定稿（08_writing）', '审稿意见全文（返修时）'],
    invocationMode: '冻结投稿版只读快照（Git Tag + 产物清单）；收到审稿意见后逐条关联已有证据或发起定向补实验，生成回复信与修订稿',
    deliverables: [
      '不可变投稿版快照（可随时回看）',
      '逐条审稿意见追踪表（已有证据 / 需补实验 / 修改位置）',
      '补实验运行记录、更新后的图表、回复信（Rebuttal）与修订稿'
    ],
    reviewCheckpoint: '逐条核对回复信与补实验数据证据链；正式投稿与提交由用户自行操作',
    failureRecovery: '保留原投稿快照不动，所有返修补实验在独立分支运行并可随时对比差异',
    downstreamDependencies: []
  }
].map(stage => ({...stage, desk:stageDesk(stage.key)}));

export function getStageByKey(stageKey) {
  return WORKFLOW_STAGES.find((s) => s.key === stageKey) || null;
}

export function getNextStage(stageKey) {
  const idx = WORKFLOW_STAGES.findIndex((s) => s.key === stageKey);
  if (idx === -1 || idx + 1 >= WORKFLOW_STAGES.length) return null;
  return WORKFLOW_STAGES[idx + 1];
}

/**
 * 计算从某阶段退回且发生实质性数据/方案变更时，所有下游受影响阶段
 */
export function getDownstreamStages(stageKey, changeType = 'substantive') {
  if (changeType === 'wording_only') {
    return [];
  }
  const visited = new Set();
  const queue = [stageKey];
  while (queue.length > 0) {
    const current = queue.shift();
    const stage = getStageByKey(current);
    if (!stage) continue;
    for (const dep of stage.downstreamDependencies) {
      if (!visited.has(dep)) {
        visited.add(dep);
        queue.push(dep);
      }
    }
  }
  return WORKFLOW_STAGES.filter((s) => visited.has(s.key)).map((s) => s.key);
}
