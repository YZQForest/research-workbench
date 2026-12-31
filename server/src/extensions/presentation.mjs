// Stable identifiers belong to the executor. Labels and descriptions belong to the reader.
import {readFileSync} from 'node:fs';
const curated=JSON.parse(readFileSync(new URL('../../skills/catalog.json',import.meta.url),'utf8'));
const builtins = {
  ...Object.fromEntries(curated.map(s=>['ext_skill_'+s.slug,[s.name,s.summary]])),
  'ext_skill_research-pathways':['科研方法推荐流','综合研究指南与公开论文，根据课题状态推荐做法，可切换复现、机制验证与投稿路径。'],
  'ext_skill_aris-topic-scout': ['选题与可行性评估','将研究方向拆成候选问题，比较相关工作、数据需求和验证成本，交付可选择的题目。'],
  'ext_skill_literature-synthesis': ['文献精读与综述','从论文中提取方法、数据、基线和局限，整理带页码或表号的横向对照表。'],
  'ext_skill_experiment-repro-audit': ['实验复现检查','核对数据划分、种子、代码版本与运行环境，列出复跑条件和证据缺口。'],
  'ext_skill_rebuttal-evidence-tracer': ['返修意见与证据追踪','把审稿意见逐条对应到原文、运行记录和改稿位置，生成逐条回复草稿。'],
  ext_tool_dblp_arxiv:['学术文献检索','使用 DBLP 与 arXiv 查找论文，记录标题、年份、作者及原文入口。'],
  ext_tool_zotero_bridge:['文献库导入','读取 Zotero 等工具导出的 BibTeX 或 RIS 文件，去重后用于筛选和精读。'],
  ext_tool_google_scholar_web:['网页文献发现','在 Google Scholar、ResearchRabbit 或 Elicit 扩展检索，再把导出的文献交回课题。'],
  ext_tool_rd_agent:['实验自动化助手','对接 Microsoft RD-Agent 的实验环境。运行前需要配置独立宿主和模型连接。'],
  ext_tool_autoresearchclaw:['独立研究评议','借助 AutoResearchClaw 探索备选方法和反例，使用前需配置对应执行程序。'],
  ext_tool_overleaf_handoff:['论文协作交接','向 Overleaf 交接论文源码、参考文献和插图，由作者在编辑器中编译与校对。']
};
export function describeExtension(ext) {
  const labels = {skill:'科研技能',mcp:'工具服务',plugin_cli:'外部工具'};
  const scope = {builtin:'内置',personal:'个人',project:'课题'};
  const [title, summary] = builtins[ext.id] || [
    ext.name, ext.config?.description || (ext.kind === 'mcp' ? '连接后可发现工具、填写调用参数，并将返回结果保存在本次课题运行中。' : '按课题选择此扩展，查看其输入、适用阶段和运行产物。')
  ];
  return {displayName:title, summary, kindLabel:labels[ext.kind] || '扩展', scopeLabel:scope[ext.scope] || '个人'};
}
