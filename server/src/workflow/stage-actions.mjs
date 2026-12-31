import {paths, practiceFor, recommendation} from './practice.mjs';
const actionPresentation = {
  venue:{outcome:"范围、政策与版本差异",symbol:"books.vertical"},
  proofs:{outcome:"校样差错与最终文件",symbol:"doc.text.magnifyingglass"},
  "questions": {
    "outcome": "三个题目与取舍依据",
    "symbol": "list.bullet"
  },
  "feasibility": {
    "outcome": "资源缺口与退出条件",
    "symbol": "magnifyingglass.circle"
  },
  "search": {
    "outcome": "带来源的论文清单",
    "symbol": "magnifyingglass"
  },
  "bibliography": {
    "outcome": "去重后的引用目录",
    "symbol": "tray.and.arrow.down"
  },
  "reading": {
    "outcome": "带原文定位的笔记",
    "symbol": "book"
  },
  "evidence": {
    "outcome": "主张与引文对照表",
    "symbol": "doc.text.magnifyingglass"
  },
  "methods": {
    "outcome": "复现步骤与缺失参数",
    "symbol": "point.3.connected.trianglepath.dotted"
  },
  "hypotheses": {
    "outcome": "机制差异与判别实验",
    "symbol": "lightbulb"
  },
  "counterexamples": {
    "outcome": "替代解释与反例测试",
    "symbol": "exclamationmark.bubble"
  },
  "protocol": {
    "outcome": "基线、指标与停止条件",
    "symbol": "list.clipboard"
  },
  "pilot": {
    "outcome": "可立即运行的验证步骤",
    "symbol": "play.circle"
  },
  "ablation": {
    "outcome": "效应量与证据缺口",
    "symbol": "chart.bar.doc.horizontal"
  },
  "robustness": {
    "outcome": "扰动条件与复验方案",
    "symbol": "checkmark.shield"
  },
  "tables": {
    "outcome": "含单位与出处的主表",
    "symbol": "tablecells"
  },
  "figures": {
    "outcome": "主张、坐标轴与数据源",
    "symbol": "chart.xyaxis.line"
  },
  "draft": {
    "outcome": "对应证据的章节草稿",
    "symbol": "pencil.line"
  },
  "audit": {
    "outcome": "按优先级排列的修订意见",
    "symbol": "checkmark.bubble"
  },
  "responses": {
    "outcome": "答复、证据与修改位置",
    "symbol": "text.bubble"
  },
  "checklist": {
    "outcome": "待提交文件与缺项",
    "symbol": "checklist"
  }
};
const guidance = {
  "01_topic": {
    "subtitle": "确定可以着手验证的研究问题",
    "fieldLabel": "研究方向",
    "intent": "independent_ideas",
    "question": "哪些题目最值得先做小规模验证？请指出数据、算力和时间上的限制。"
  },
  "02_lit_search": {
    "subtitle": "建立可回溯的相关工作清单",
    "fieldLabel": "检索范围",
    "intent": "find_similar_work",
    "question": "这组检索词可能漏掉哪些同义术语、代表工作或相邻领域？"
  },
  "03_lit_read": {
    "subtitle": "对照原文，定位方法、主张与证据",
    "fieldLabel": "研读重点",
    "intent": "read_evidence",
    "question": "请逐项区分原文的证据、作者的推断和仍需核实的问题，标出原文位置。"
  },
  "04_innovation": {
    "subtitle": "把想法写成可以被推翻的假设",
    "fieldLabel": "研究设想",
    "intent": "challenge_innovation",
    "question": "最接近的方法是什么？哪个反例最能检验这个创新点？"
  },
  "05_experiment": {
    "subtitle": "把假设落到可复跑的对照实验",
    "fieldLabel": "实验目标",
    "intent": "audit_fairness",
    "question": "请检查基线、数据划分和评价指标是否公平，指出最应补做的对照。"
  },
  "06_verify": {
    "subtitle": "检验结果是否足以支撑研究主张",
    "fieldLabel": "待检验的结果",
    "intent": "explain_anomaly",
    "question": "哪些混杂因素能解释这个结果？请设计成本最低的复验。"
  },
  "07_synthesize": {
    "subtitle": "将分散的实验结果整理成图表",
    "fieldLabel": "汇总范围",
    "intent": "audit_summary",
    "question": "分组、单位和汇总口径是否一致？哪些图表会误导读者？"
  },
  "08_writing": {
    "subtitle": "用已核实的证据组织论文并内审",
    "fieldLabel": "写作任务",
    "intent": "review_manuscript",
    "question": "请指出稿件中证据不足的论断，并给出可执行的修改意见。"
  },
  "09_submission": {
    "subtitle": "逐条处理评审意见，核对提交材料",
    "fieldLabel": "修订要求",
    "intent": "review_response",
    "question": "逐条答复是否解决了审稿人的问题？请标出缺少证据或修改位置的条目。"
  }
};
const worksheets = {
  "questions": [
    "已有研究线索",
    "观察或问题",
    "可用证据",
    "希望验证什么"
  ],
  "feasibility": [
    "候选题目对照",
    "候选题目",
    "必需资源",
    "关键限制"
  ],
  "hypotheses": [
    "待验证的机制",
    "假设",
    "最近似方法",
    "可观察差异"
  ],
  "counterexamples": [
    "反例线索",
    "原主张",
    "替代解释",
    "区分两者的观测"
  ],
  "protocol": [
    "实验分组",
    "组别或基线",
    "改变的变量",
    "固定条件"
  ],
  "pilot": [
    "最小试验步骤",
    "操作",
    "预期现象",
    "停止条件"
  ],
  "ablation": [
    "消融观测",
    "变体或基线",
    "指标与实测值",
    "运行或文件来源"
  ],
  "robustness": [
    "复验条件",
    "扰动或数据集",
    "观测结果",
    "复验次数"
  ],
  "tables": [
    "结果记录",
    "条件或分组",
    "实测值与单位",
    "来源"
  ],
  "figures": [
    "图表规划",
    "要支持的主张",
    "横轴与纵轴",
    "数据来源"
  ],
  "draft": [
    "章节提纲",
    "段落要点",
    "对应证据",
    "引用或图表"
  ],
  "audit": [
    "待内审的段落",
    "稿件位置",
    "原文主张",
    "证据出处"
  ],
  "responses": [
    "逐条审稿意见",
    "意见编号",
    "审稿人原文",
    "已修改的位置"
  ],
  "checklist": [
    "提交材料清单",
    "文件或材料",
    "当前版本",
    "待处理项"
  ]
};
const action = (id, title, instruction, input = 'context') => ({id, title, instruction, input, worksheet: worksheets[id], ...actionPresentation[id]});
export const STAGE_DESKS = {
  '01_topic': ['研究问题', 'scope', '研究方向、已有资源或想排除的问题', [
    action('questions','拟定候选题目','围绕研究方向提出三个可证伪的题目，以表格比较最近似工作、可观测差异、成本和主要风险。'),
    action('feasibility','评估可行性','核对候选题目的数据、算力和时间约束，分别列出能立即做的验证、缺失条件和放弃标准。')]],
  '02_lit_search': ['文献检索', 'magnifyingglass', '检索关键词，例如 cache admission policy', [
    action('search','检索论文','根据本次真实检索结果生成文献清单，保留来源与入口，标明未覆盖范围。','query'),
    action('bibliography','导入并去重','解析提供的书目，将去重后的论文按相关性组织成可复查清单。','bibliography')]],
  '03_lit_read': ['文献研读', 'book.pages', '可选：这篇论文里你最关注什么？', [
    action('reading','生成精读笔记','按研究问题、方法、数据与基线、结论、局限制作精读笔记。每个判断附原文短引和文件页码或可查找段落。','paper'),
    action('evidence','摘取证据','制作主张、原文短引、页码或段落、证据强度四列的证据表。只引用选中的原文。','paper'),
    action('methods','拆解方法','提取方法的输入输出、算法步骤、复现条件、未说明的超参数，每项标明原文位置。','paper')]],
  '04_innovation': ['创新假设', 'lightbulb', '待验证的想法或最接近的方法', [
    action('hypotheses','构建假设矩阵','以上游文献和用户想法为输入，逐项列出近似方法、机制差异、支持证据、可证伪假设和判别实验。'),
    action('counterexamples','寻找反例','为每个候选创新点提出替代解释，给出成本最低的反例测试和否定条件。')]],
  '05_experiment': ['实验设计', 'flask', '实验对象、资源预算或目标指标', [
    action('protocol','编制实验方案','交付可复跑实验方案，列明基线、数据划分、控制变量、指标、预算和停止条件。'),
    action('pilot','设计最小试验','根据上游假设设计一次最小规模试验，列出操作步骤、预期日志、成功判据和重跑命令。')]],
  '06_verify': ['结果验证', 'checkmark.seal', '待检验的主张或异常结果', [
    action('ablation','分析消融结果','根据已有实验数值配对比较基线与消融，明确效应量、样本单位和证据不足的主张。'),
    action('robustness','检查稳健性','逐项检查随机种子、跨负载或数据集差异、误差区间和失败样本，给出针对性复验方案。')]],
  '07_synthesize': ['实验汇总', 'tablecells', '需要汇总的指标、分组或单位', [
    action('tables','整理结果主表','从输入的真实结果生成主表，保留指标单位、聚合口径和运行来源；缺失数据用待补标出。'),
    action('figures','规划图表','将研究主张与图表对应，列明实际数据来源、图形、横纵轴、不确定性和复算办法。')]],
  '08_writing': ['论文编辑', 'text.document', '章节、目标会刊或内审重点', [
    action('draft','起草论文章节','基于已批准证据组织指定章节；将图表、研究主张和文献出处对应，证据不足处明确标记。'),
    action('audit','执行论文内审','按主张、对应证据、问题位置、具体修订建议检查稿件，优先处理影响结论的问题。')]],
  '09_submission': ['投稿与修订', 'envelope', '审稿意见、修订位置或投稿要求', [
    action('venue','选择目标期刊','依据实际贡献与期刊范围对照稿件，区分已核实的条款和需作者查证的项目。'),
    action('proofs','核对录用校样','根据提供的录用通知、校样与作者指南核对交付，明确需要作者处理的条目。'),
    action('responses','编制逐条回复','把审稿意见拆成问题、答复、对应证据、修改位置、仍需完成事项，不将计划写成已完成。'),
    action('checklist','核查投稿材料','核对稿件版本、补充材料、图表与引用，列出缺失文件、需作者确认的事项和交付清单。')]]
};
export function stageDesk(key) {
  const [title, icon, placeholder, actions] = STAGE_DESKS[key];
  const fields = {
    '01_topic':['可用数据','资源与时间约束'], '04_innovation':['最接近的方法','证伪条件'],
    '05_experiment':['对照基线','主指标','算力与时间预算'], '06_verify':['对照组','扰动条件','验收阈值'],
    '07_synthesize':['分组维度','聚合方式与单位'], '08_writing':['目标会刊','章节与篇幅'],
    '09_submission':['审稿意见编号','稿件修改位置']
  };
  return {...guidance[key], title, icon, placeholder, paths, defaults:Object.fromEntries(paths.map(p=>[p.id,recommendation(key,p.id)])), actions:actions.map(a=>({...a,practice:practiceFor(a.id)})), fields: fields[key] || []};
}
export const skillStages = {
  'ext_skill_matplotlib': ["07_synthesize", "08_writing"],
  'ext_skill_statistical-analysis': ["05_experiment", "06_verify", "07_synthesize"],
  'ext_skill_scikit-learn': ["05_experiment", "06_verify"],
  'ext_skill_polars': ["05_experiment", "07_synthesize"],
  'ext_skill_networkx': ["05_experiment", "07_synthesize"],
  'ext_skill_sympy': ["04_innovation", "05_experiment", "06_verify"],
  'ext_skill_seaborn': ["07_synthesize", "08_writing"],

  'ext_skill_综述筛选记录':['02_lit_search','03_lit_read','08_writing'],
  'ext_skill_数据复用清单':['05_experiment','07_synthesize','09_submission'],
  'ext_skill_统计功效审查':['05_experiment','06_verify'],
  'ext_skill_图表核查':['07_synthesize','08_writing','09_submission'],
  'ext_skill_数据许可核查':['02_lit_search','05_experiment','09_submission'],
  'ext_skill_aris-topic-scout':['01_topic','04_innovation'],
  'ext_skill_literature-synthesis':['02_lit_search','03_lit_read','04_innovation','08_writing'],
  'ext_skill_experiment-repro-audit':['05_experiment','06_verify','07_synthesize'],
  'ext_skill_rebuttal-evidence-tracer':['08_writing','09_submission']
};
