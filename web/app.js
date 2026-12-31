const state = {
  projects: [],
  workflow: [],
  activeProject: null,
  activeStageKey: '01_topic',
  activeCandidateId: '',
  providers: [],
  servers: [],
  extensions: [],
  popularCatalog: [],
  doctor: null
};

async function api(path, options = {}) {
  const resp = await fetch(path, {
    headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': sessionStorage.getItem('workbenchToken') || '', ...(options.headers || {}) },
    ...options
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.message || data.error || `HTTP ${resp.status}`);
  return data;
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3200);
}

function pillTone(st) {
  if (['approved', 'ready', 'connected', 'callable', 'configured', 'forwarding'].includes(st)) return 'success';
  if (['awaiting_review', 'needs_config', 'needs_auth', 'needs_login', 'untested'].includes(st)) return 'warning';
  if (['needs_recheck', 'unreachable', 'failed', 'unavailable', 'disconnected'].includes(st)) return 'danger';
  if (['running'].includes(st)) return 'accent';
  return 'neutral';
}

function statusLabel(st) {
  const map = {
    pending: '待开始', ready: '就绪', awaiting_review: '待审核', approved: '已批准',
    needs_recheck: '待复核', running: '运行中', connected: '已连接', unreachable: '不可达',
    untested: '尚未连接', configured_untested: '已配置', succeeded: '已完成', cancelled: '已停止', failed: '失败', disabled: '已停用', needs_config: '待配置', needs_auth: '待登录', needs_login: '待登录',
    callable: '可直接调用', file_handoff: '文件交接', web_entry: '网页协作', configured: '已配置转发', stopped: '未启动'
  };
  return map[st] || st;
}

function openModal({ title, bodyHtml, onConfirm }) {
  const backdrop = document.getElementById('modal-backdrop');
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  backdrop.classList.remove('hidden');

  const close = () => backdrop.classList.add('hidden');
  document.getElementById('modal-close').onclick = close;
  document.getElementById('modal-cancel').onclick = close;
  document.getElementById('modal-confirm').onclick = async () => {
    const keepOpen = await onConfirm();
    if (!keepOpen) close();
  };
}

async function refreshAll() {
  const [pRes, provRes, srvRes, extRes, docRes, workflow] = await Promise.all([
    api('/api/projects'),
    api('/api/providers'),
    Promise.resolve({servers:[]}),
    api('/api/extensions?viewer=web'),
    api('/api/env/doctor'), api('/api/workflow/stages')
  ]);
  state.favorites = new Set((await api('/api/model-favorites')).ids);
  state.workflow = workflow.stages;
  state.prompts = workflow.prompts;
  renderWorkflow();
  state.projects = pRes.projects || [];
  state.providers = provRes.providers || [];
  state.servers = srvRes.servers || [];
  state.extensions = extRes.extensions || [];
  state.popularCatalog = extRes.popularCatalog || [];
  state.doctor = docRes;

  renderProjectList();
  renderProviders();

  renderExtensions();
  renderDoctor();
  renderProfile();

  if (state.activeProject) {
    await loadProject(state.activeProject.id);
  } else if (state.projects.length > 0) {
    const recent = localStorage.getItem("recentProject");
    await loadProject(state.projects.find(p => p.id === recent)?.id || state.projects[0].id);
  }
}

const byId = id => document.getElementById(id);
const escapeText = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let panel = 'stage-work';
let selectedMaterials = new Set();
let generation = 0;
let pendingProject = '';
let busy = false;
let readyCandidate = '';

function setPanel(next) {
  panel = next;
  const toolHost = next === 'stage-work' ? byId('task-model') : document.querySelector('.compose-box');
  toolHost.append(document.querySelector('.compose-tools'));
  document.querySelector('.compose-tools').hidden = !['conversation','stage-work'].includes(next);
  byId('inp-instruction').hidden = next !== 'conversation'; byId('btn-run-stage').hidden = next !== 'conversation';
  for (const button of document.querySelectorAll('[data-panel]')) {
    byId(button.dataset.panel).hidden = button.dataset.panel !== next;
    button.classList.toggle('current', button.dataset.panel === next);
  }
}
for (const button of document.querySelectorAll('[data-panel]')) button.onclick = () => setPanel(button.dataset.panel);

byId('show-stage-brief').onclick = () => {
  const stage = state.workflow.find(s => s.key === state.activeStageKey);
  const brief = state.prompts?.stages[stage?.key];
  if (!brief) return;
  const sections = [
    ['目标',brief.goal], ['工作方法',brief.procedure], ['输入',stage.requiredInputs.join('、')],
    ['交付',stage.deliverables.join('；')], ['审核',brief.verification + ' ' + brief.pauseCondition],
    ['遇到阻碍时',stage.failureRecovery]
  ];
  const bodyHtml = sections.map(([label,value]) => '<h4>' + label + '</h4><p>' + escapeText(value) + '</p>').join('') +
    '<details><summary>全局科研指令</summary><p class="file-preview">' + escapeText(state.prompts.global.content) + '</p></details>';
  openModal({title:stage.name + ' · 阶段任务书',bodyHtml,onConfirm:() => true});
};

// Page state belongs to a single project and stage, including its paper selection.
let workspaceKey = '', paperGeneration = 0, pageTexts = [], pageIndex = 0;
function selectedAction() {
  return state.workflow.find(s => s.key === state.activeStageKey)?.desk.actions.find(a => a.id === byId('action-list').value);
}
let sheetRows = new Map(), shownSheet = '', stageTextKey = '', stageTexts = new Map();
function renderWorksheet(action) {
  const host = byId('task-worksheet');
  host.hidden = !action.worksheet;
  if (!action.worksheet || shownSheet === workspaceKey + action.id) return;
  shownSheet = workspaceKey + action.id;
  const [title,...labels] = action.worksheet;
  if (!sheetRows.has(action.id)) sheetRows.set(action.id,[labels.map(()=>'')]);
  const rows = sheetRows.get(action.id);
  function redraw() {
    const heading = document.createElement('header'), name = document.createElement('strong'), add = document.createElement('button');
    name.textContent = title; add.textContent = '＋ 添加一行';
    add.onclick = () => { rows.push(labels.map(()=>'')); redraw(); host.querySelector('tbody tr:last-child input').focus(); };
    heading.append(name,add);
    const table = document.createElement('table'), head = table.createTHead().insertRow();
    for (const label of [...labels,'']) { const th = document.createElement('th'); th.textContent = label; head.append(th); }
    const body = table.createTBody();
    rows.forEach((row,index) => {
      const tr = body.insertRow();
      row.forEach((value,i) => {
        const input = document.createElement('input'); input.value = value; input.placeholder = labels[i];
        input.setAttribute('aria-label',labels[i] + '，第 ' + (index+1) + ' 行');
        input.oninput = () => { row[i] = input.value; }; tr.insertCell().append(input);
      });
      const remove = document.createElement('button'); remove.textContent = '−'; remove.setAttribute('aria-label','移除第 ' + (index+1) + ' 行');
      remove.onclick = () => { rows.splice(index,1); if(!rows.length) rows.push(labels.map(()=>'')); redraw(); };
      tr.insertCell().append(remove);
    });
    host.replaceChildren(heading,table);
  }
  redraw();
}
function worksheetText(action) {
  if (!action?.worksheet) return '';
  const [title,...labels] = action.worksheet;
  const rows = (sheetRows.get(action.id) || []).map(row=>row.flatMap((v,i)=>v.trim() ? [labels[i] + '：' + v] : []).join('；')).filter(Boolean);
  return rows.length ? [title,...rows].join('\n') : '';
}
let emptyPath = 'adaptive', manualAction = false, savingPath = false;
function guideEnabled() {
  return state.extensions.some(e=>e.id === 'ext_skill_research-pathways' && e.enabled && e.effectiveStatus === 'callable');
}
function suggestion(stage) {
  const p = state.activeProject;
  return p?.stages.find(s=>s.stage_key === stage.key)?.recommendation || stage.desk.defaults?.[p?.researchPath || emptyPath];
}
byId('research-path').onchange = async e => {
  const next = e.target.value, p = state.activeProject;
  if (!p) { emptyPath = next; manualAction = false; renderStageWorkspace(); return; }
  savingPath = true; renderStageWorkspace();
  try {
    await api('/api/projects/' + p.id + '/research-path',{method:'PUT',body:JSON.stringify({path:next})});
    if (state.activeProject?.id === p.id) { manualAction = false; await loadProject(p.id); }
  } catch(err) { toast(err.message); }
  finally { savingPath = false; renderStageWorkspace(); }
};
function refreshAction() {
  const action = selectedAction();
  if (!action) return;
  const stage = state.workflow.find(s => s.key === state.activeStageKey);
  const key = action.input === 'bibliography' ? 'bibliography' : 'input';
  if (key !== stageTextKey) {
    if (stageTextKey) stageTexts.set(stageTextKey, byId('stage-input').value);
    byId('stage-input').value = stageTexts.get(key) || ''; stageTextKey = key;
  }
  byId("current-action").textContent=action.title+" · "+(action.outcome||"");
  renderWorksheet(action);
  byId('paper-reader').hidden = action.input !== 'paper';
  byId('field-caption').textContent = action.input === 'bibliography' ? 'BibTeX 或 RIS 书目' : action.input === 'query' ? '检索词' : action.input === 'paper' ? '研读重点（选填）' : stage.desk.fieldLabel;
  byId('stage-input').placeholder = action.input === 'bibliography' ? '粘贴书目或打开文件…' : stage.desk.placeholder;
  byId('bib-file').hidden = action.input !== 'bibliography';
  for (const button of byId('task-choices').children) button.setAttribute('aria-pressed',String(button.dataset.id === action.id));
  const recommended = suggestion(stage), guided = guideEnabled() && action.practice;

  for (const b of byId('task-choices').children) b.classList.toggle('recommended',Boolean(guided && b.dataset.id === recommended?.action));
  byId('stage-execute').textContent = (guided ? (recommended?.action === action.id ? '执行推荐 · ' : '执行所选 · ') : '') + action.title;
  byId('stage-execute').disabled = busy || savingPath || (action.input === 'paper' && !pageTexts.length);
}
function renderStageWorkspace() {
  const stage = state.workflow.find(s => s.key === state.activeStageKey);
  if (!stage?.desk) return;
  const p = state.activeProject, key = (p?.id || '') + '/' + stage.key;
  if (key !== workspaceKey) {
    manualAction = false; workspaceKey = key; stageTextKey = ''; stageTexts = new Map(); sheetRows = new Map(); shownSheet = ''; ++paperGeneration; pageTexts = []; pageIndex = 0;
    byId('stage-input').value = ''; byId('paper-text').textContent = '';
    byId('whole-paper').checked = true;
    byId('action-list').replaceChildren(...stage.desk.actions.map(a => new Option(a.title,a.id)));
    byId('task-choices').replaceChildren(...stage.desk.actions.map(action => {
      const button = document.createElement('button');
      button.dataset.id = action.id;
      const title = document.createElement('strong'), outcome = document.createElement('small');
      title.textContent = action.title; outcome.textContent = action.outcome;
      button.append(title,outcome); button.onclick = () => { manualAction = true; byId('action-list').value = action.id; refreshAction(); };
      return button;
    }));
    const details = byId('task-options');
    details.open = false; details.hidden = !stage.desk.fields.length;
    details.querySelector('summary').textContent = stage.desk.fields.join('、');
    byId('paper-choice').replaceChildren();
    byId('structured-fields').replaceChildren(...(stage.desk.fields || []).map(label => {
      const field = document.createElement('label'), input = document.createElement('input');
      field.textContent = label; input.dataset.key = label; input.placeholder = '选填'; field.append(input); return field;
    }));
  }
  const proposed = suggestion(stage), pathPicker = byId('research-path');
  byId('path-bar').hidden = !guideEnabled() || !proposed;
  pathPicker.replaceChildren(...(stage.desk.paths || []).map(p=>new Option(p.name,p.id)));
  pathPicker.value = p?.researchPath || emptyPath; pathPicker.disabled = savingPath || busy;
  byId('route-reason').textContent = proposed?.reason || '';
  if (!manualAction && guideEnabled() && proposed) byId('action-list').value = proposed.action;
  const picker = byId('paper-choice'), selected = picker.value;
  const papers = (p?.materials || []).filter(m => !/\.(bib|ris)$/i.test(m.name));
  picker.replaceChildren(...papers.map(m => new Option(m.name,m.id)));
  if (papers.some(m => m.id === selected)) picker.value = selected;
  if (stage.key === '03_lit_read' && picker.value && picker.value !== selected) loadReader();
  if (!picker.value) { pageTexts = []; byId('paper-text').textContent = '导入论文后可在这里阅读原文。'; updatePage(); }
  byId('work-title').textContent = stage.desk.title;
  byId('stage-subtitle').hidden=true;
  refreshAction();
  const skill = byId('skill'), oldSkill = skill.value;
  const available = state.extensions.filter(e => (!e.project_id || e.project_id === p?.id) && e.enabled && e.kind === 'skill' && e.effectiveStatus === 'callable' && e.supportedStages.includes(stage.key));
  skill.replaceChildren(new Option('不附加技能',''),...available.map(e => new Option(e.displayName,e.id)));
  if (available.some(e => e.id === oldSkill)) skill.value = oldSkill;
  const inputs = (p?.stages || []).filter(s => s.stage_order < stage.order && s.approved_candidate_id && !s.stale_reason && s.status !== 'needs_recheck');
  byId('source-list').replaceChildren(...inputs.map(s => {
    const b = document.createElement('button'); b.textContent = s.meta.name + ' · v' + s.approved_version_num;
    b.onclick = async () => {
      try { const doc = await api('/api/projects/' + p.id + '/candidate-content?candidateId=' + s.approved_candidate_id);
        openModal({title:b.textContent,bodyHtml:'<pre class="file-preview">' + escapeText(doc.markdown) + '</pre>',onConfirm:() => true});
      } catch(e) { toast(e.message); }
    }; return b;
  }));
  if (p && ['06_verify','07_synthesize'].includes(stage.key)) {
    for (const c of p.candidates.filter(c=>inputs.some(s=>s.approved_candidate_id===c.id))) {
      (c.artifacts || []).forEach((a,index)=>{
        const b = document.createElement('button'); b.textContent = '打开产物 · ' + a.path.split('/').at(-1);
        b.onclick = async () => { try { const out = await api('/api/projects/' + p.id + '/candidates/' + c.id + '/artifacts/' + index);
          openModal({title:out.name,bodyHtml:'<pre class="file-preview">'+escapeText(out.content)+'</pre>',onConfirm:()=>true}); } catch(e){toast(e.message);} };
        byId('source-list').append(b);
      });
    }
  }
  if (p && stage.key === '09_submission' && inputs.length) {
    const b = document.createElement('button'); b.textContent='保存批准版本快照';
    b.onclick=async()=>{ try {const result=await api('/api/projects/'+p.id+'/snapshot',{method:'POST',body:JSON.stringify({label:'submission-'+Date.now()})});toast('已保存快照 '+result.label);}catch(e){toast(e.message);} };
    byId('source-list').append(b);
  }
  if (!inputs.length) byId('source-list').textContent = '当前没有可继承的已批准成果。';
  for (const step of (p?.stages || []).filter(s => s.stage_order < stage.order && ['awaiting_review','needs_recheck'].includes(s.status))) {
    const b = document.createElement('button'); b.textContent = step.meta.name + ' · ' + statusLabel(step.status) + '，查看候选';
    b.onclick = async () => { if (busy) return; state.activeStageKey = step.stage_key; state.activeCandidateId = ''; panel = 'result'; localStorage.setItem('stage.'+p.id, step.stage_key); await renderActiveStageDetail(); };
    byId('source-list').append(b);
  }
  byId('source-box').hidden = !p;
  byId('research-progress').hidden = false;
  const activity=(p?.runs||[]).filter(r=>r.stage_key===state.activeStageKey).slice(0,4);
  byId('stage-activity').innerText='本步记录\n'+(activity.map(r=>[r.instruction||r.model_id,statusLabel(r.status),...(p.candidates||[]).filter(c=>c.run_id===r.id).map(c=>'输出 · '+c.title)].join('　')).join('\n')||'尚无运行');
  const list=byId('progress-list');list.replaceChildren();byId('progress-stops').replaceChildren();
  byId('progress-count').textContent=p?p.title:'尚未创建课题';
  if(!p){list.textContent='新建课题并填写研究目标后，可分析下一步。';return}
  const summary=document.createElement('p');summary.textContent=p.plan?.assessment || p.direction;list.append(summary);
  for(const step of p.plan?.steps || []){
    const button=document.createElement('button');button.textContent=step.title+' · '+step.deliverable;
    button.onclick=async()=>{if(busy)return;state.activeStageKey=step.stage;state.activeCandidateId='';panel='stage-work';await renderActiveStageDetail();byId('stage-input').value=[byId('stage-input').value,step.title,step.deliverable].filter(Boolean).join('\n')};list.append(button);
  }
  const analyze=document.createElement('button');analyze.textContent=p.plan?.stale?'进展有变化 · 重新分析':p.plan?'重新分析':'分析课题并规划下一步';list.append(analyze);
  analyze.onclick=async()=>{analyze.disabled=true;analyze.textContent='正在分析…';try{await api('/api/projects/'+p.id+'/plan',{method:'POST',body:JSON.stringify({provider:byId('sel-provider').value,model:byId('sel-model').value})});if(state.activeProject?.id===p.id)await loadProject(p.id)}catch(e){toast(e.message);analyze.textContent='重新分析'}finally{analyze.disabled=false}};

}
function updatePage() {
  byId('paper-page').textContent = pageTexts.length ? '原文分段 ' + (pageIndex+1) + ' / ' + pageTexts.length : '';
  byId('page-prev').disabled = pageIndex < 1;
  byId('page-next').disabled = pageIndex + 1 >= pageTexts.length;
  if (pageTexts.length) byId('paper-text').textContent = pageTexts[pageIndex];
}
async function loadReader() {
  const generation = ++paperGeneration;
  const m = byId('paper-choice').value, p = state.activeProject;
  pageTexts = []; pageIndex = 0; updatePage(); refreshAction();
  if (!m || !p) return;
  byId('paper-text').textContent = '正在读取原文…';
  try {
    const {content} = await api('/api/projects/' + p.id + '/materials/' + m);
    if (generation !== paperGeneration) return;
    pageTexts = content.startsWith('〔第 ') ? content.split(/\n\n(?=〔第 )/) : (content.match(/[\s\S]{1,3000}/gu) || []);
    updatePage(); refreshAction();
  } catch(e) { if (generation === paperGeneration) byId('paper-text').textContent = e.message; }
}
async function extractPaper(file) {
  if (!/\.pdf$/i.test(file.name)) return new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  const library = await import('/vendor/pdfjs/pdf.min.mjs');
  library.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  const loading = library.getDocument({data:await file.arrayBuffer(),cMapUrl:'/vendor/pdfjs/cmaps/',cMapPacked:true,isEvalSupported:false});
  const doc = await loading.promise;
  const pages = [];
  try {
    for (let n=1; n<=doc.numPages; n++) {
      const page = await doc.getPage(n), text = await page.getTextContent();
      const content = text.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim();
      if (content) pages.push('〔第 ' + n + ' 页〕\n' + content);
    }
  } finally { await loading.destroy(); }
  if (!pages.length) throw Error('此 PDF 没有可提取文字，请先进行 OCR。');
  return pages.join('\n\n');
}

function renderWorkflow() {
  renderStageWorkspace();
  const p = state.activeProject;
  byId('flow-steps').replaceChildren(...state.workflow.map(s => {
    const button = document.createElement('button');
    const selected = state.activeStageKey === s.key;
    button.className = selected ? 'current' : '';
    button.setAttribute('aria-current', selected ? 'step' : 'false');
    const number = document.createElement('small'); number.textContent = String(s.order).padStart(2,'0');
    button.append(number, s.name);
    button.title = s.reviewCheckpoint;
    button.onclick = () => {
      if (busy) return;
      document.querySelector('[data-view="workbench"]').click();
      if (p) {
        byId('stage-select').value = s.key; byId('stage-select').onchange();
      } else {
        state.activeStageKey = s.key; byId('desk-direction').textContent = s.reviewCheckpoint;
        renderWorkflow(); setPanel('stage-work');
      }
    };
    return button;
  }));
}

function renderProjectList() {
  const list = byId('project-list');
  list.replaceChildren();
  for (const p of state.projects) {
    const button = document.createElement('button');
    button.className = 'project-item' + (p.id === state.activeProject?.id ? ' active' : '');
    button.textContent = p.title;
    button.onclick = () => { document.querySelector('[data-view="workbench"]').click(); loadProject(p.id); };
    list.append(button);
  }
}

async function loadProject(id) {
  pendingProject = id;
  const {project} = await api('/api/projects/' + id);
  if (pendingProject !== id) return;
  if (state.activeProject?.id !== id) {
    state.activeCandidateId = ''; selectedMaterials.clear(); panel = 'stage-work';
    const saved = localStorage.getItem('stage.' + id) || project.runs[0]?.stage_key;
    state.activeStageKey = (project.stages.find(s => s.stage_key === saved) || project.stages.find(s => s.status === 'awaiting_review') || project.stages.find(s => s.status === 'ready') || project.stages[0]).stage_key;
    byId('inp-instruction').value = '';
  }
  localStorage.setItem('recentProject',id);
  localStorage.setItem('stage.' + id,state.activeStageKey);
  state.activeProject = project;
  renderProjectList();
  await renderActiveStageDetail();
}

function markdown(text) {
  const fragment = document.createDocumentFragment();
  const lines = text.split('\n');
  let code = null;
  const cells = line => line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(cell=>cell.trim().replace(/\\\|/g,'|'));
  const clean = value => value.replace(/\*\*([^*]+)\*\*/g,'$1');
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      if (code) code = null;
      else { code = document.createElement('pre'); fragment.append(code); }
      continue;
    }
    if (code) { code.append(line + '\n'); continue; }
    if (!line.trim()) continue;
    if (line.trim().startsWith('|') && lines[i+1]?.trim().startsWith('|') && cells(lines[i+1]).every(cell=>/^:?-{2,}:?$/.test(cell))) {
      const wrapper = document.createElement('div'), table = document.createElement('table');
      wrapper.className = 'research-table'; wrapper.append(table); fragment.append(wrapper);
      const appendRow = (target,values,tag) => {
        const row = target.insertRow();
        for (const value of values) { const cell = document.createElement(tag); cell.textContent = clean(value); row.append(cell); }
      };
      appendRow(table.createTHead(),cells(line),'th'); i++;
      const body = table.createTBody();
      while (lines[i+1]?.trim().startsWith('|')) appendRow(body,cells(lines[++i]),'td');
      continue;
    }
    const el = document.createElement(/^#{1,6}\s+/.test(line) ? 'h3' : 'p');
    el.textContent = clean(line.replace(/^#{1,6}\s+/,'')); fragment.append(el);
  }
  return fragment;
}

async function renderActiveStageDetail() {
  renderWorkflow();
  const fetchId = ++generation;
  readyCandidate = '';
  const p = state.activeProject;
  const stage = p.stages.find(s => s.stage_key === state.activeStageKey);
  const candidates = p.candidates.filter(c => c.stage_key === stage.stage_key);
  if (!candidates.some(c => c.id === state.activeCandidateId)) state.activeCandidateId = candidates[0]?.id || '';
  const candidate = candidates.find(c => c.id === state.activeCandidateId);
  byId('project-name').textContent = p.title;
  byId('desk-title').textContent = stage.meta.name;
  byId('desk-direction').textContent = p.direction;
  byId('inp-instruction').placeholder = '给研究助手一条指令…';
  document.body.classList.add('has-project');
  document.querySelector('.desk-symbol').hidden = true;
  for (const id of ['stage-select','desk-tabs','paperclip']) byId(id).hidden = false;
  const stages = byId('stage-select');
  stages.replaceChildren(...p.stages.map(s => new Option(s.meta.shortName + ' · ' + statusLabel(s.status), s.stage_key)));
  stages.value = stage.stage_key;
  stages.onchange = () => {
    if (busy) return; selectedMaterials.clear();
    state.activeStageKey = stages.value; localStorage.setItem('stage.' + p.id, stages.value); state.activeCandidateId = ''; panel = 'stage-work'; byId('inp-instruction').value = ''; renderActiveStageDetail();
  };
  const selectCandidate = id => { state.activeCandidateId = id; panel = 'result'; renderActiveStageDetail(); };
  const runs = p.runs.filter(r => r.stage_key === stage.stage_key);
  byId('conversation').innerHTML = runs.length ? [...runs].reverse().map(r => {
    const c = candidates.find(v => v.run_id === r.id);
    return (r.instruction ? '<div class="turn user">' + escapeText(r.instruction) + '</div>' : '') +
      '<div class="turn"><strong>研究助手</strong><p>' + escapeText(c?.summary || r.error_message || statusLabel(r.status)) + '</p>' +
      (c ? '<button data-open="' + escapeText(c.id) + '">阅读成果 v' + c.version_num + '</button>' : '') + '</div>';
  }).join('') : '<h3>本阶段要解决的问题</h3><p>' + escapeText(stage.meta.reviewCheckpoint) + '</p><ul>' + stage.meta.deliverables.map(d => '<li>' + escapeText(d) + '</li>').join('') + '</ul>';
  byId('conversation').querySelectorAll('[data-open]').forEach(b => b.onclick = () => selectCandidate(b.dataset.open));
  byId('candidate-tabs').replaceChildren(...candidates.map(c => {
    const b = document.createElement('button'); b.textContent = 'v' + c.version_num + (c.is_approved ? ' · 已批准' : '');
    b.disabled = c.id === candidate?.id; b.onclick = () => selectCandidate(c.id); return b;
  }));
  byId('btn-approve-next').textContent = ['01_topic','02_lit_search'].includes(stage.stage_key) ? '通过并配置下一步' : '通过并开始下一步';
  byId('review').hidden = true; byId('review').open = false;
  byId('inp-rationale').value = ''; byId('inp-constraints').value = '';
  byId('handoff-viewer').textContent = candidate ? '正在读取成果…' : '本阶段还没有候选成果。';
  byId('runs-box').replaceChildren(...runs.map(r => {
    const row = document.createElement('p');
    row.textContent = (r.model_id || '') + ' · ' + statusLabel(r.status) + ' · ' + r.id + ' ';
    if (r.envSnapshot?.practiceAction) {
      const desk = state.workflow.find(s=>s.key===r.stage_key)?.desk;
      const route = desk?.actions.find(a=>a.id===r.envSnapshot.practiceAction), track = desk?.paths.find(p=>p.id===r.envSnapshot.researchPath);
      if (route && track) row.append(track.name + ' · ' + route.title + '　');
    }
    const log = document.createElement('button'); log.textContent = '查看日志';
    log.onclick = async () => {
      const result = await api('/api/projects/' + p.id + '/runs/' + r.id + '/log');
      openModal({title:'运行日志',bodyHtml:'<pre class="file-preview">' + escapeText(result.content) + '</pre>',onConfirm:() => false});
    };
    row.append(log);
    if (r.status === 'running') {
      const cancel = document.createElement('button'); cancel.textContent = '停止运行';
      cancel.onclick = async () => { await api('/api/projects/' + p.id + '/runs/' + r.id + '/cancel',{method:'POST'}); toast('已请求停止'); };
      row.append(cancel);
    }
    return row;
  }));
  if (!runs.length) byId('runs-box').textContent = '本阶段还没有运行。';
  byId('file-list').innerHTML = (p.materials || []).map(m => '<div class="file-row"><label><input type="checkbox" data-material="' + escapeText(m.id) + '"' + (selectedMaterials.has(m.id) ? ' checked' : '') + '> ' + escapeText(m.name) + '</label> <button data-preview="' + escapeText(m.id) + '">预览</button></div>').join('');
  byId('file-list').querySelectorAll('[data-material]').forEach(b => b.onchange = () => { if (b.checked) selectedMaterials.add(b.dataset.material); else selectedMaterials.delete(b.dataset.material); });
  byId('file-list').querySelectorAll('[data-preview]').forEach(b => b.onclick = async () => {
    const m = await api('/api/projects/' + p.id + '/materials/' + b.dataset.preview);
    openModal({title:m.name, bodyHtml:'<pre class="file-preview">' + escapeText(m.content) + '</pre>', onConfirm:() => false});
  });
  setPanel(panel);
  if (candidate) {
    const {markdown:doc} = await api('/api/projects/' + p.id + '/candidate-content?candidateId=' + candidate.id);
    if (fetchId !== generation) return;
    const body = (doc.split('## 候选成果正文\n')[1] || doc).split('\n## 产物清单')[0];
    byId('handoff-viewer').replaceChildren(markdown(body));
    const details = document.createElement('details');
    const summary = document.createElement('summary'); summary.textContent = '完整交接文件';
    const raw = document.createElement('pre'); raw.textContent = doc;
    details.append(summary, raw); byId('handoff-viewer').append(details);
    for (const [i, artifact] of (candidate.artifacts || []).entries()) {
      const button = document.createElement('button'); button.textContent = artifact.path;
      button.onclick = async () => {
        const file = await api('/api/projects/' + p.id + '/candidates/' + candidate.id + '/artifacts/' + i);
        openModal({title:file.name,bodyHtml:'<pre class="file-preview">' + escapeText(file.content) + '</pre>',onConfirm:() => false});
      };
      byId('handoff-viewer').append(button);
    }
    readyCandidate = candidate.id; byId('review').hidden = false;
  }
  const {links} = await api('/api/projects/' + p.id + '/evidence');
  if (fetchId !== generation) return;
  byId('evidence-box').textContent = '';
  byId('evidence-links').replaceChildren(...links.map(l => {
    const b = document.createElement('button'); b.textContent = l.target_label || l.target_id;
    b.onclick = () => { byId('trace-target-input').value = l.target_id; byId('btn-trace-back').click(); }; return b;
  }));
  if (!links.length) byId('evidence-links').textContent = '暂无已登记的证据。';
}

byId('add-compatible').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await api('/api/providers/compatible',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    form.reset(); form.closest('details').open = false; await refreshAll(); toast('已添加，在该连接下可查看密钥变量');
  } catch(error) { toast(error.message); }
};
function renderProviders() {
  const sel = document.getElementById('sel-provider');
  const modelSel = document.getElementById('sel-model');
  const usable = state.providers.filter(p => p.enabled && ['ready','configured_untested','configured'].includes(p.status) && p.models?.length);
  sel.replaceChildren(new Option('选择连接',''),...state.providers.map(p => {
    const available = usable.some(c => c.id === p.id);
    const option = new Option(p.name + (available ? '' : ' · ' + statusLabel(p.status)),p.id);
    option.disabled = !available; return option;
  }));
  const chatSelect=byId('chat-choice'), previous=chatSelect.value;
  chatSelect.replaceChildren(...usable.flatMap(p=>p.models.map(m=>new Option(p.name+' · '+m.name,JSON.stringify([p.id,m.id])))));
  if(Array.from(chatSelect.options).some(o=>o.value===previous))chatSelect.value=previous;
  function syncFavorites(){
    const quick=byId('favorite-quick');
    const choices=usable.flatMap(p=>p.models.filter(m=>state.favorites.has(p.id+'/'+m.id)).map(m=>[p.name+' · '+m.name,JSON.stringify([p.id,m.id])]));
    quick.hidden=!choices.length;quick.replaceChildren(new Option('常用模型',''),...choices.map(([name,id])=>new Option(name,id)));
    quick.onchange=()=>{if(!quick.value)return;const [id,m]=JSON.parse(quick.value);sel.value=id;sel.onchange();modelSel.value=m;modelSel.onchange()};
    const old=chatSelect.value;
    chatSelect.replaceChildren();
    if(choices.length){const group=document.createElement('optgroup');group.label='常用模型';group.append(...choices.map(([name,id])=>new Option(name,id)));chatSelect.append(group)}
    const group=document.createElement('optgroup');group.label='全部模型';group.append(...usable.flatMap(p=>p.models.map(m=>new Option(p.name+' · '+m.name,JSON.stringify([p.id,m.id])))));chatSelect.append(group);
    if(old && !choices.length)chatSelect.value=old;
    refreshChatEffort();
  }
  syncFavorites();
  const last = localStorage.getItem('modelConnection');
  sel.value = usable.find(p => p.id === last)?.id || usable.find(p => p.channel_type === 'subscription')?.id || usable[0]?.id || '';
  const effort = byId('sel-effort');
  function syncEffort() {
    const levels = usable.find(p => p.id === sel.value)?.models.find(m => m.id === modelSel.value)?.efforts || [];
    const names = {low:'快速', medium:'标准', high:'深入', xhigh:'更深入', max:'最高', ultra:'超高'};
    effort.replaceChildren(new Option('默认推理',''), ...levels.map(id => new Option(names[id] || id,id)));
    const saved = localStorage.getItem('effort.' + sel.value + '.' + modelSel.value);
    effort.value = levels.includes(saved) ? saved : '';
    effort.hidden = !levels.length;
  }
  effort.onchange = () => localStorage.setItem('effort.' + sel.value + '.' + modelSel.value,effort.value);
  function syncModels() {
    const p = usable.find(x => x.id === sel.value);
    modelSel.replaceChildren(...(p?.models || []).map(m => new Option(m.name,m.id)));
    const saved = localStorage.getItem('model.' + sel.value);
    if (p?.models.some(m => m.id === saved)) modelSel.value = saved;
    if (!p) modelSel.replaceChildren(new Option('请先连接模型',''));
    syncEffort();
  }
  sel.onchange = () => { localStorage.setItem('modelConnection',sel.value); syncModels(); };
  modelSel.onchange = () => { localStorage.setItem('model.' + sel.value,modelSel.value); syncEffort(); };
  renderStageWorkspace(); setPanel(panel);
  syncModels();

  const mine = p => p.id.startsWith('compatible_') || usable.some(x=>x.id===p.id) || p.models?.length;
  const providerCard = (p) => `
    <div class="surface-card" data-connection="${escapeText(p.id)}">
      <div class="card-header">
        <strong>${escapeText(p.name)}</strong>
        <span class="pill ${pillTone(p.status)}">${escapeText(statusLabel(p.status))}</span>
      </div>
      <div class="chip-row" style="margin-bottom:8px">
        <span class="pill accent">${p.channel_type === 'subscription' ? '本机订阅' : '独立 API 计费'}</span>
        <span class="pill neutral">${p.host_scope === 'mac_only' ? '仅限 Mac' : '跨端可用'}</span>
      </div>
      ${p.channel_type === 'api_key' ? '<p class="small">本机密钥变量　<code>' + escapeText(p.credential_ref.replace(/^env:/,'')) + '</code></p><button data-refresh="' + escapeText(p.id) + '">读取账户模型</button>' : ''}
      <div class="muted small">${p.models?.length && usable.some(item=>item.id === p.id) ? p.models.length + ' 个模型可用' : ''}</div>
    </div>
  `;
  byId('providers-list').innerHTML=state.providers.filter(mine).map(providerCard).join('')+
    '<details><summary>添加供应商连接</summary>'+state.providers.filter(p=>!mine(p)).map(providerCard).join('')+'</details>';
  api('/api/model-prices').then(({rows})=>{
    for(const card of byId('providers-list').querySelectorAll('[data-connection]')){
      const p=state.providers.find(item=>item.id===card.dataset.connection);if(!p || !mine(p))continue;
      const details=document.createElement('details'),heading=document.createElement('summary');heading.textContent='模型与价格 · 美元 / 百万 Token';details.append(heading);
      for(const r of rows.filter(x=>x.provider===p.id)){const line=document.createElement('p');line.textContent=r.name+'　在线 '+(r.input??'—')+' / '+(r.output??'—')+'　批量 '+(r.batchInput??'—')+' / '+(r.batchOutput??'—');const label=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.checked=state.favorites.has(p.id+'/'+r.model);
      box.onchange=async()=>{box.disabled=true;try{const result=await api('/api/model-favorites',{method:'PUT',body:JSON.stringify({provider:p.id,model:r.model,selected:box.checked})});state.favorites=new Set(result.ids);syncFavorites()}catch(e){box.checked=!box.checked;toast(e.message)}finally{box.disabled=false}};
      label.append(box,'常用　');line.prepend(label);details.append(line)}card.append(details)
    }
  }).catch(e=>toast(e.message));
  byId('providers-list').querySelectorAll('[data-refresh]').forEach(button => {
    button.onclick = async () => {
      button.disabled = true;
      try { const result = await api('/api/providers/' + button.dataset.refresh + '/refresh-models',{method:'POST'});
        await refreshAll(); toast('已读取 ' + result.count + ' 个模型');
      } catch(error) { toast(error.message); } finally { button.disabled = false; }
    };
  });
}


function renderExtensions() {
  document.getElementById('installed-extensions').innerHTML = state.extensions.map((e) => `
    <div class="surface-card">
      <div class="card-header">
        <strong>${escapeText(e.displayName)}</strong>
        <span class="pill ${pillTone(e.effectiveStatus)}">${escapeText(statusLabel(e.effectiveStatus))}</span>
      </div>
      <p>${escapeText(e.summary)}</p><div class="muted small">${escapeText(e.kindLabel)} · ${escapeText(e.scopeLabel)} · v${escapeText(e.pinned_version)}</div>
      ${e.unavailableReason ? `<div class="small" style="color:var(--warning);margin-top:6px">${escapeText(e.unavailableReason)}</div>` : ''}
    </div>
  `).join('');

  api('/api/setup').then(setup=>{
    if(document.activeElement!==byId('custom-prompt')&&!byId('custom-prompt').dataset.dirty)byId('custom-prompt').value=setup.prompt;
    byId('popular-skills').replaceChildren(...setup.skills.map(skill=>{
      const card=document.createElement('article'),title=document.createElement('strong'),desc=document.createElement('p'),button=document.createElement('button');
      card.className='surface-card';title.textContent=skill.name;desc.textContent=skill.summary;
      button.textContent=skill.installed?'已安装':'安装';button.disabled=skill.installed;
      button.onclick=async()=>{button.disabled=true;try{await api('/api/setup/install',{method:'POST',body:JSON.stringify({slug:skill.slug})});await refreshAll()}catch(e){toast(e.message);button.disabled=false}};
      card.append(title,desc,button);return card;
    }));
  }).catch(e=>toast(e.message));
}

function renderDoctor() {
  if (!state.doctor) return;
  document.getElementById('doctor-list').innerHTML = state.doctor.items.map((it) => `
    <div class="surface-card">
      <div class="card-header">
        <strong>${escapeText(it.name)}</strong>
        <span class="pill ${pillTone(it.status)}">${escapeText(statusLabel(it.status))}</span>
      </div>
      <div class="muted small">${escapeText(it.purpose)}</div>
      <div class="muted small" style="margin-top:6px">路径：<code>${escapeText(it.path)}</code> · 版本：<code>${escapeText(it.version)}</code></div>
      <div class="muted small" style="margin-top:4px">配置建议：<code>${escapeText(it.fixPlan)}</code></div>
    </div>
  `).join('');
}

let personalDashboard;
function renderProfile() {
  if (!byId('view-profile').classList.contains('active')) return;
  if (personalDashboard) return personalDashboard.refresh();
  personalDashboard = window.mountResearchProfile(byId('personal-dashboard'), (path, method='GET', body) =>
    api(path, {method, ...(body ? {body:JSON.stringify(body)} : {})}));
}

// 侧边导航切换
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`view-${btn.dataset.view}`).classList.add('active');
    if (btn.dataset.view === 'profile') renderProfile();
  };
});

document.getElementById('btn-theme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
};

document.getElementById('btn-new-project').onclick = () => {
  openModal({
    title: '新建科研课题',
    bodyHtml: `
      <label class="field"><span>课题名称</span><input id="m-proj-title" placeholder="课题名称" /></label>
      <label class="field"><span>研究方向与目标</span><textarea id="m-proj-dir" rows="3"></textarea></label>
      <label class="field"><span>协作模式</span>
        <select id="m-proj-mode">
          
          <option value="local">仅本机课题（纯本地存储）</option>
        </select>
      </label>
    `,
    onConfirm: async () => {
      const title = document.getElementById('m-proj-title').value.trim();
      const direction = document.getElementById('m-proj-dir').value.trim();
      const mode = document.getElementById('m-proj-mode').value;
      if (!title) return true;
      const res = await api('/api/projects', { method: 'POST', body: JSON.stringify({ title, direction: direction || title, mode, researchPath:emptyPath }) });
      toast(`已创建课题：${res.project.title}`);
      await refreshAll();
      await loadProject(res.project.id);
    }
  });
};



byId('paperclip').onclick = () => { setPanel('files'); byId('upload').click(); };
byId('upload').onchange = async e => {
  let p = state.activeProject;
  try {
    for (const f of e.target.files) {
      if (f.size > 50*1024*1024) throw Error('文件超过 50 MiB，请分段导入');
      const content = await extractPaper(f);
      if (!content.trim() || content.length > 180000) throw Error('每份材料应含 1 至 18 万字符，请分段导入');
      if (!p) {
        const res = await api('/api/projects',{method:'POST',body:JSON.stringify({researchPath:emptyPath,title:f.name,direction:'文献研读',mode:'local'})});
        p = res.project; localStorage.setItem('stage.' + p.id,state.activeStageKey);
        state.projects.unshift(p); await loadProject(p.id);
      }
      const m = await api('/api/projects/' + p.id + '/materials', {method:'POST', body:JSON.stringify({name:f.name,content})});
      if (state.activeProject?.id === p.id) selectedMaterials.add(m.id);
    }
  } catch(error) { toast(error.message); } finally { e.target.value = ''; if (p && state.activeProject?.id === p.id) await loadProject(p.id); }
};
byId('action-list').onchange = () => {manualAction = true; refreshAction();};
byId('paper-choice').onchange = loadReader;
byId('import-paper').onclick = () => byId('upload').click();
byId('page-prev').onclick = () => { pageIndex--; updatePage(); };
byId('page-next').onclick = () => { pageIndex++; updatePage(); };
byId('bib-upload').onchange = async event => { const file = event.target.files[0]; if (file) byId('stage-input').value = await file.text(); };
byId('btn-run-stage').onclick = () => runWorkspace(null);
byId('stage-execute').onclick = () => runWorkspace(selectedAction());
async function runWorkspace(action) {
  const extra = action ? Array.from(byId('structured-fields').querySelectorAll('input')).filter(x=>x.value.trim()).map(x=>x.dataset.key + '：' + x.value.trim()) : [];
  const field = [byId(action ? 'stage-input' : 'inp-instruction').value.trim(),worksheetText(action),...extra].filter(Boolean).join('\n');
  if (action && !field && (['query','bibliography'].includes(action.input) || (!state.activeProject && action.input !== 'paper'))) return toast('请填写本次操作所需的内容');
  const input = field || action?.title;
  const paper = byId('paper-choice').value;
  const selected = byId('skill').value, selectedName = byId('skill').selectedOptions[0]?.text;
  const excerpt = action?.input === 'paper' && !byId('whole-paper').checked ? pageTexts[pageIndex] : '';
  if (action?.input === 'paper' && (!paper || !pageTexts.length)) return toast('请先导入并选择论文');
  if (busy || !input) return;
  if (!byId('sel-model').value) return toast('请先连接并选择模型');
  busy = true; byId('btn-run-stage').disabled = true; byId('desk-status').setAttribute('aria-busy','true');
  byId('desk-status').textContent = '正在运行本阶段…';
  try {
    if (!state.activeProject) {
      const {project} = await api('/api/projects',{method:'POST',body:JSON.stringify({researchPath:emptyPath,title:input.slice(0,40),direction:input,mode:'local',defaultProviderId:byId('sel-provider').value,defaultModelId:byId('sel-model').value})});
      localStorage.setItem("stage." + project.id,state.activeStageKey);
      state.projects.unshift(project); await loadProject(project.id);
      byId('inp-instruction').value = input;
    }
    const p = state.activeProject, stage = state.activeStageKey;
    const opts = {guided:Boolean(action?.practice && guideEnabled()),stageKey:stage, modelId:byId('sel-model').value,reasoningEffort:byId('sel-effort').value, providerId:byId('sel-provider').value,
      tools:[selected || 'model'], toolLabel:action?.title || (selected ? selectedName : '模型'),
      parentCandidateId:state.activeCandidateId, actionId:action?.id || '', sourceExcerpt:excerpt || '', materialIds:action?.input === 'paper' ? [paper] : [...selectedMaterials], userInstruction:input};
    byId('desk-status').textContent = '研究助手正在处理指令，可在「运行与证据」查看状态。';
    const poll = setInterval(async () => {
      if (pendingProject !== p.id || state.activeStageKey !== stage || panel !== 'runs') return;
      try { await loadProject(p.id); } catch {}
    }, 1800);
    let response;
    try { response = await api('/api/projects/' + p.id + '/run',{method:'POST',body:JSON.stringify(opts)}); }
    finally { clearInterval(poll); }
    if (state.activeProject.id === p.id && state.activeStageKey === stage) {
      state.activeCandidateId = response.candidateId; panel = 'result'; byId('inp-instruction').value = ''; await loadProject(p.id);
    }
    byId('desk-status').textContent = '候选成果已保存，等待审核';
  } catch (error) { byId('desk-status').textContent = error.message; }
  finally { busy = false; byId('btn-run-stage').disabled = false; byId('desk-status').removeAttribute('aria-busy'); }
};
byId('inp-instruction').onkeydown = e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') byId('btn-run-stage').click(); };

let consultation;
byId('btn-ask-other-ai').onclick = async () => {
  const stage = state.workflow.find(s=>s.key === state.activeStageKey);
  if (!stage) return;
  consultation = {project:state.activeProject?.id,stage,candidate:state.activeProject?.candidates.find(c=>c.stage_key === stage.key && c.id === state.activeCandidateId)?.id || ''};
  byId('consult-form').reset(); byId('consult-stage').textContent = stage.desk.title;
  byId('consult-project-label').hidden = Boolean(consultation.project);
  byId('consult-prepare').hidden = false; byId('consult-review').hidden = true;
  byId('consult-question').value = stage.desk.question; byId('consult-status').textContent = '';
  byId('consult-submit').textContent = '生成提问稿'; byId('consult-history-label').hidden = true; byId('consult-dialog').showModal();
  const ctx = consultation;
  if (ctx.project) try {
    const {sessions} = await api('/api/projects/' + ctx.project + '/external-ai?stageKey=' + stage.key);
    if (ctx !== consultation) return;
    const picker = byId('consult-history');
    picker.replaceChildren(new Option('新咨询',''),...sessions.map(s=>new Option(s.target_service + ' · ' + s.prompt_text.split('补充说明：').at(-1).slice(0,40),s.id)));
    byId('consult-history-label').hidden = !sessions.length;
    picker.onchange = () => { const saved = sessions.find(s=>s.id === picker.value); if (!saved) return;
      ctx.session = saved.id; byId('consult-service').value = saved.target_service;
      byId('consult-draft').textContent = saved.prompt_text; byId('consult-answer').value = saved.response_text;
      byId('consult-adopt').value = (saved.adoptedItems || []).join('\n');
      byId('consult-prepare').hidden = true; byId('consult-review').hidden = false; byId('consult-submit').textContent = '保存问答并带回课题';
    };
  } catch(error) { if(ctx === consultation) byId('consult-status').textContent = error.message; }
};
byId('consult-dialog').oncancel = event => { if(byId('consult-submit').disabled) event.preventDefault(); };
byId('consult-close').onclick = () => byId('consult-dialog').close();
byId('consult-copy').onclick = async () => {
  try { await navigator.clipboard.writeText(byId('consult-draft').textContent); byId('consult-status').textContent = '提问稿已复制'; }
  catch { const range = document.createRange(); range.selectNodeContents(byId('consult-draft')); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); byId('consult-status').textContent = '已选中提问稿，可按 Ctrl / ⌘ + C 复制'; }
};
byId('consult-form').onsubmit = async event => {
  event.preventDefault(); const ctx = consultation, submit = byId('consult-submit');
  if (submit.disabled) return; submit.disabled = true; byId('consult-close').disabled = true;
  const value = id => byId('consult-' + id).value.trim();
  try {
    if (!ctx.session) {
      if (!value('question')) throw Error('请填写咨询问题');
      if (!ctx.project) {
        if (!value('project')) throw Error('请填写课题名称，以便保存这次咨询');
        const {project} = await api('/api/projects',{method:'POST',body:JSON.stringify({researchPath:emptyPath,title:value('project'),direction:value('question'),mode:'local'})});
        ctx.project = project.id; localStorage.setItem('stage.' + ctx.project,ctx.stage.key);
        state.projects.unshift(project);
        const stageInput = byId('stage-input').value, action = selectedAction()?.id;
        stageTexts.set(stageTextKey,stageInput);
        const pendingRows = sheetRows, pendingTexts = stageTexts;
        const fields = Array.from(byId('structured-fields').querySelectorAll('input'),x=>x.value);
        await loadProject(project.id);
        sheetRows = pendingRows; stageTexts = pendingTexts; stageTextKey = ''; shownSheet = '';
        if(action) {manualAction = true;byId('action-list').value = action;refreshAction();}
        Array.from(byId('structured-fields').querySelectorAll('input')).forEach((x,i)=>x.value = fields[i] || '');
      }
      const {session} = await api('/api/projects/' + ctx.project + '/external-ai/draft',{method:'POST',body:JSON.stringify({
        stageKey:ctx.stage.key,stageName:ctx.stage.desk.title,candidateId:ctx.candidate,targetService:value('service'),
        userQuestion:value('question'),selectedFiles:value('excerpt') ? [{label:'用户选段',content:value('excerpt')}] : []
      })});
      ctx.session = session.id; byId('consult-draft').textContent = session.prompt_text;
      byId('consult-prepare').hidden = true; byId('consult-review').hidden = false;
      byId('consult-status').textContent = '复制到所选 AI，获得回答后粘贴在这里。';
      submit.textContent = '保存问答并带回课题';
    } else {
      if (!value('answer')) throw Error('请先粘贴回答');
      const adopted = value('adopt');
      await api('/api/projects/' + ctx.project + '/external-ai/' + ctx.session + '/response',{method:'POST',body:JSON.stringify({
        responseText:value('answer'),adoptedItems:adopted ? [adopted] : [],captureMethod:'paste'
      })});
      if (adopted) { const input = byId('inp-instruction'); input.value = [input.value, '结合 ' + value('service') + ' 的意见：' + adopted].filter(Boolean).join('\n'); setPanel('conversation'); }
      byId('consult-dialog').close(); toast('问答已保存到当前阶段');
    }
  } catch(error) { byId('consult-status').textContent = error.message; }
  finally { submit.disabled = false; byId('consult-close').disabled = false; }
};

async function submitApproval(action) {
  if (!state.activeProject || (!readyCandidate || readyCandidate !== state.activeCandidateId)) return toast('请先选中一个候选版本');
  const constraints = document.getElementById('inp-constraints').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const res = await api(`/api/projects/${state.activeProject.id}/approve`, {
    method: 'POST',
    body: JSON.stringify({
      stageKey: state.activeStageKey,
      candidateId: state.activeCandidateId,
      action,
      rationale: document.getElementById('inp-rationale').value,
      constraints,
      nextRunOptions: {useStageDesk:true,providerId:byId('sel-provider').value,modelId:byId('sel-model').value,reasoningEffort:byId('sel-effort').value,tools:['model']},
      deviceId: 'web_browser'
    })
  });
  if (res.needsInput && res.nextStageKey) { state.activeStageKey = res.nextStageKey; state.activeCandidateId = ''; panel = 'stage-work'; }
  if (res.nextRunResult?.ok) {
    const next = state.activeProject.stages.find(s => s.stage_order === state.activeProject.stages.find(s => s.stage_key === state.activeStageKey).stage_order + 1);
    if (next) { state.activeStageKey = next.stage_key; state.activeCandidateId = res.nextRunResult.candidateId; panel = 'result'; }
  }
  toast(res.ok ? (res.deduplicated ? '已幂等忽略重复批准' : '审核已批准并写入工作区与 Git 快照') : res.message);
  await loadProject(state.activeProject.id);
}

document.getElementById('btn-approve-only').onclick = () => submitApproval('approve_only');
document.getElementById('btn-approve-next').onclick = () => submitApproval('approve_and_next');

document.getElementById('btn-rollback').onclick = async () => {
  if (!state.activeProject) return;
  const res = await api(`/api/projects/${state.activeProject.id}/rollback`, {
    method: 'POST',
    body: JSON.stringify({ targetStageKey: state.activeStageKey, changeType: 'substantive', reason: '修改数据划分或方案' })
  });
  toast(res.note);
  await loadProject(state.activeProject.id);
};

document.getElementById('btn-trace-back').onclick = async () => {
  if (!state.activeProject) return;
  const targetId = document.getElementById('trace-target-input').value.trim();
  if (!targetId) return;
  const res = await api(`/api/projects/${state.activeProject.id}/evidence/trace-back?targetId=${encodeURIComponent(targetId)}`);
  document.getElementById('evidence-box').textContent = JSON.stringify(res, null, 2);
};

document.getElementById('btn-discover-codex').onclick = async () => {
  const res = await api('/api/providers/codex/discover', { method: 'POST' });
  toast(res.discovery.note);
  refreshAll();
};

byId('btn-toggle-share').onclick = async () => {
  const {profile} = await api('/api/profile');
  const enabled = !profile.shareEnabled;
  openModal({title: enabled ? '分享科研主页' : '撤销分享',bodyHtml: enabled ? '将公开昵称和个人简介。' : '原链接将停止提供资料。',onConfirm:async () => {
    const result = await api('/api/profile/share',{method:'POST',body:JSON.stringify({enabled,fields:['nickname','bio']})});
    if (enabled) setTimeout(() => openModal({title:'分享地址',bodyHtml:'<code>' + escapeText(location.origin + '/api/public/profile/' + result.profile.share_token) + '</code>',onConfirm:() => false}),0);
    else toast('已撤销分享');
  }});
};
document.getElementById('btn-refresh-doctor').onclick = async () => {
  state.doctor = await api('/api/env/doctor?refresh=1');
  renderDoctor();
  toast('环境复检完成');
};

window.addEventListener('unhandledrejection', e => { toast(e.reason?.message || '操作失败'); });
async function connect() {
  try { await refreshAll(); byId('mac-status-text').textContent = '服务已连接'; }
  catch (err) {
    byId('mac-status-text').textContent = '尚未连接'; byId('desk-status').textContent = err.message;
    if (err.message.includes('未授权')) openModal({ title:'连接工作台', bodyHtml:'<label class="field">服务访问令牌<input type="password" id="auth-token"></label>', onConfirm:async () => { sessionStorage.setItem('workbenchToken',byId('auth-token').value); setTimeout(connect,0); } });
  }
}
connect();

byId('preparation').onclick=()=>document.querySelector('[data-view="extensions"]').click();
byId('custom-prompt').oninput=e=>e.target.dataset.dirty='1';
byId('save-custom').onclick=async()=>{await api('/api/setup',{method:'PUT',body:JSON.stringify({prompt:byId('custom-prompt').value})});delete byId('custom-prompt').dataset.dirty;toast('已保存')};
byId('recommend-model').onclick=async function(){
 const stage=state.activeStageKey;
 this.disabled=true;
 const box=document.createElement('div');box.id='ranked-models';byId('ranked-models')?.remove();this.parentElement.after(box);
 try{const {rows}=await api('/api/recommend',{method:'POST',body:JSON.stringify({stage,action:selectedAction()?.id,task:byId('stage-input').value,topic:state.activeProject?.title||''})});
 if(stage!==state.activeStageKey)return;
 for(const r of rows){const b=document.createElement('button');b.textContent=r.model+' · '+r.score+' 分 · '+r.reason;b.onclick=()=>{const p=byId('sel-provider');p.value=r.provider;p.onchange();const m=byId('sel-model');m.value=r.model;m.onchange();box.remove()};box.append(b)}
 if(!rows.length)box.textContent='当前没有可用候选';
 }catch(e){box.textContent=e.message}finally{this.disabled=false}
};
function refreshChatEffort(){
 const [channel,model]=JSON.parse(byId('chat-choice').value||'[]');
 const levels=state.providers.find(p=>p.id===channel)?.models?.find(m=>m.id===model)?.efforts||[];
 const menu=byId('chat-effort');menu.replaceChildren(new Option('思考 · 默认',''),...levels.map(e=>new Option('思考 · '+({low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'极高',none:'关闭',minimal:'最低'}[e]||e),e)));
 menu.disabled=!levels.length;
}
byId('chat-choice').onchange=refreshChatEffort;
function showMessages(messages){
 const stream=byId('chat-history');stream.replaceChildren(...messages.map(line=>{
 const item=document.createElement('article'),role=document.createElement('small'),mine=line.startsWith('用户：');
 if(mine)item.className='mine';role.textContent=mine?'你':'科研助手';item.append(role,document.createTextNode(line.replace(/^(用户|助手)：/,'')));return item;
 }));stream.scrollTop=stream.scrollHeight;
}
async function attachmentFrame(file){
 const url=URL.createObjectURL(file),video=file.type.startsWith('video/'),el=document.createElement(video?'video':'img');
 try{await new Promise((ok,fail)=>{el[video?'onloadeddata':'onload']=ok;el.onerror=()=>fail(Error('无法读取附件'));el.src=url});
 const w=video?el.videoWidth:el.naturalWidth,h=video?el.videoHeight:el.naturalHeight,scale=Math.min(1,800/Math.max(w,h));
 const canvas=document.createElement('canvas');canvas.width=Math.max(1,w*scale);canvas.height=Math.max(1,h*scale);canvas.getContext('2d').drawImage(el,0,0,canvas.width,canvas.height);return canvas.toDataURL('image/jpeg',0.75);
 }finally{URL.revokeObjectURL(url)}
}
byId('chat-prompt').onkeydown=e=>{if(e.key==='Enter' && (e.metaKey||e.ctrlKey) && !e.isComposing){e.preventDefault();if(!e.repeat)byId('chat-send').click()}};
const chatSessions=byId('chat-session');
async function loadChats(selected){
 const list=await api('/api/assistant/history');
 chatSessions.replaceChildren(new Option('新对话',''),...list.sessions.map(s=>new Option(s.title,s.id)));
 chatSessions.value=selected??list.sessions[0]?.id??'';
 await chatSessions.onchange();
}
chatSessions.onchange=async()=>{const id=chatSessions.value,data=id?await api('/api/assistant/history?id='+encodeURIComponent(id)):{history:[]};if(chatSessions.value===id)showMessages(data.history)};
byId('chat-new').onclick=()=>{chatSessions.value='';byId('chat-history').textContent='';byId('chat-prompt').value=''};
const mediaChooser=byId('media-choice'),kindChooser=byId('chat-kind');
kindChooser.onchange=async()=>{
 const kind=kindChooser.value;byId('chat-effort').hidden=byId('chat-attach').hidden=kind!=='chat';byId('chat-choice').hidden=kind!=='chat';mediaChooser.hidden=kind==='chat';
 byId('media-check').hidden=kind!=='video'||!localStorage.getItem('assistant.video.pending');
 if(kind==='chat')return;
 mediaChooser.replaceChildren();const {rows}=await api('/api/model-prices');if(kind!==kindChooser.value)return;
 for(const p of state.providers){
   const options=rows.filter(r=>r.provider===p.id && r.mediaKind===kind);if(!options.length)continue;
   const g=document.createElement('optgroup');g.label=p.name;
   g.append(...options.map(r=>new Option(r.name+(r.needsUnlock?' · 在 Mac 解锁渠道':''),JSON.stringify([r.provider,r.model]))));mediaChooser.append(g);
 }
};
byId('media-check').onclick=async function(){
 const pending=JSON.parse(localStorage.getItem('assistant.video.pending')||'null');if(!pending)return;
 this.disabled=true;
 try{const reply=await api('/api/media',{method:'POST',body:JSON.stringify(pending)});
 if(reply.file||['failed','cancelled'].includes(reply.status)){localStorage.removeItem('assistant.video.pending');this.hidden=true}
 if(reply.id&&chatSessions.value===pending.session)await loadChats(reply.id);toast(reply.file?'视频已保存':reply.status);
 }catch(e){toast(e.message)}finally{this.disabled=false}
};
byId('chat-send').onclick=async function(){
 const field=byId('chat-prompt'),kind=kindChooser.value,choice=kind==='chat'?byId('chat-choice'):mediaChooser;if(!field.value.trim()||!choice.value)return;
 if(kind==='video' && localStorage.getItem('assistant.video.pending'))return toast('请先检查上一项视频任务');
 this.disabled=kindChooser.disabled=chatSessions.disabled=byId('chat-new').disabled=true;
 try{const [provider,model]=JSON.parse(choice.value);
 const payload={provider,model,prompt:field.value,session:chatSessions.value,project:state.activeProject?.id,kind,saveHistory:true};
 if(kind==='chat'){payload.reasoningEffort=byId('chat-effort').value;const file=byId('chat-file').files[0];if(file)payload.images=[await attachmentFrame(file)]}
 const result=await api(kind==='chat'?'/api/assistant':'/api/media',{method:'POST',body:JSON.stringify(payload)});
 if(result.job){localStorage.setItem('assistant.video.pending',JSON.stringify({...payload,session:result.id,job:result.job}));byId('media-check').hidden=false}
 if(result.id)await loadChats(result.id);field.value='';byId('chat-file').value='';
 }catch(e){toast(e.message)}finally{this.disabled=kindChooser.disabled=chatSessions.disabled=byId('chat-new').disabled=false}
};
loadChats().catch(e=>toast(e.message));
