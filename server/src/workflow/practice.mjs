import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('../../skills/research-pathways/references/routes.json',import.meta.url),'utf8'));
export const skillID = 'ext_skill_research-pathways';

export const paths = [
  {id:'adaptive',name:'按课题进度推荐'},
  {id:'replicate',name:'复现与基准比较'},
  {id:'mechanism',name:'新方法与机制验证'},
  {id:'publish',name:'整理论文与发表'}
];
const defaults = ['questions','search','reading','hypotheses','pilot','ablation','tables','draft','venue'];
const alternatives = {
  replicate:['feasibility','search','methods','counterexamples','pilot','robustness','tables','audit','checklist'],
  mechanism:['questions','search','evidence','hypotheses','protocol','ablation','figures','draft','venue'],
  publish:['feasibility','search','evidence','counterexamples','protocol','robustness','figures','audit','checklist']
};
export function practiceFor(id) {
  const {refs,...route} = catalog.routes[id];
  return {...route,sources:refs.map(ref=>catalog.sources[ref])};
}
export function requirePath(id) {
  if (!paths.some(p=>p.id===id)) throw new Error('未识别的研究路径');
  return id;
}
export function recommendation(key,path='adaptive',context={}) {
  const i = Number(key.slice(0,2))-1;
  const manual = alternatives[path];
  if (manual) return {action:manual[i],reason:paths.find(p=>p.id===path).name + '路径优先采用这项方法。'};
  const {approvedAction,hasHypothesis,hasMetrics,hasBibliography,needsReview} = context;
  const pick = (action,reason)=>({action,reason});
  if (needsReview && key==='08_writing') return pick('audit','上游交接发生变化，先复核稿件中的主张和引文。');
  if (key==='01_topic' && approvedAction==='questions') return pick('feasibility','已有批准的问题卡，可以检查资源和退出条件。');
  if (key==='02_lit_search' && hasBibliography) return pick('bibliography','课题材料中有书目文件，可选择打开或粘贴后去重。');
  if (key==='03_lit_read' && approvedAction==='reading') return pick('evidence','已有批准的精读笔记，可逐项绑定原文证据。');
  if (key==='04_innovation' && approvedAction==='hypotheses') return pick('counterexamples','已有批准的假设矩阵，可以用替代解释检验它。');
  if (key==='05_experiment' && (approvedAction==='pilot' || hasHypothesis)) return pick('protocol',approvedAction==='pilot'?'已批准最小试验方案，可以据此规划完整对照。':'已有批准的创新假设，可以据此设计区分机制的对照。');
  if (key==='06_verify' && approvedAction==='ablation') return pick('robustness','已有批准的消融分析，接下来检验结论的适用范围。');
  if (key==='06_verify' && !hasMetrics) return pick('robustness','上游尚无已批准的指标文件，可先设计针对性复验，实测结论仍需数据。');
  if (key==='07_synthesize' && approvedAction==='tables') return pick('figures','已有批准的结果主表，可按主张组织图表。');
  if (key==='08_writing' && approvedAction==='draft') return pick('audit','已有批准的章节草稿，可以审核主张与证据的一致性。');
  if (key==='09_submission' && ['venue','responses'].includes(approvedAction)) return pick('checklist','已批准选刊或修订成果，可核对对应提交材料。');
  return pick(defaults[i],['先把研究方向缩小到一个能检验的问题。','先建立可重复的检索记录与原文队列。','从选中论文的主张、方法和限制入手。','先把机制差异写成可证伪预测。','先用最小规模验证运行和测量链路。','已有上游指标文件，优先核对配对比较和效应。','先整理指标口径与运行来源。','先把可核查的证据组织成章节。','先确认目标刊与稿件类型相符；有审稿意见或校样时可直接换路。'][i]);
}
export function routeInstructions(route) {
  return [
    '本次选定路线的适用条件：' + route.when,
    ...route.steps.map((step,i)=>(i+1) + '. ' + step),
    '交付：' + route.deliverable, '核查：' + route.check, '后续分支：' + route.after,
    '方法依据（仅供说明研究方法）：', ...route.sources.map(s=>s.title + ' ' + s.url + ' — ' + s.lesson)
  ].join('\n');
}
