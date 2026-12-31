/* The browser and the Mac profile share the same readouts and formatting. */
window.mountResearchProfile = function(root,request) {
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const prettyPlan = plan => ({plus:'Plus',pro:'Pro',free:'Free',team:'Team',business:'Business',enterprise:'Enterprise'}[plan] || plan);
  const fmt=v=>v==null?'—':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0}).format(v);
  const usd=v=>v==null?'—':'US$'+new Intl.NumberFormat('en-US',{maximumFractionDigits:8}).format(v);
  const instant=t=>t?new Date(t).toLocaleString('zh-CN',{hour12:false}):'—';
  const duration=v=>v==null || v===0?'—':v<1000?Math.round(v)+' ms':(v/1000).toFixed(1)+' 秒';
  const channel=v=>({api_key:'API',subscription:'本机订阅'}[v]||v||'—');
  const stage=k=>({ '01_topic':'选题','02_lit_search':'文献检索','03_lit_read':'文献研读','04_innovation':'创新点','05_experiment':'实验设计','06_verify':'结果验证','07_synthesize':'实验汇总','08_writing':'论文编辑','09_submission':'投稿与修订' }[k]||k||'—');
  const q=s=>root.querySelector(s);
  let profile, ledger, quotas, days=30, provider='', model='', page=1, scopeVersion=0, editing=false;
  root.innerHTML=`<header class="rp-identity"><div class="rp-avatar" aria-hidden="true">研</div><div class="rp-person"><h1>个人科研主页</h1><div data-bio></div><div data-areas></div></div><button data-edit>编辑资料</button></header>
  <form class="rp-edit" hidden><label>昵称<input name="nickname" maxlength="80" required></label><label>GitHub 用户名<input name="github" maxlength="60"></label><label>研究方向（用逗号分隔）<input name="areas" maxlength="300"></label><label>个人简介<textarea name="bio" rows="2" maxlength="600"></textarea></label><footer><button type="button" data-cancel>取消</button><button class="rp-primary">保存资料</button></footer></form><div data-profile-error role="status"></div>
  <section><header class="rp-head"><h2>账户额度</h2><button data-quota-refresh>刷新额度</button></header><div data-quotas aria-live="polite">正在读取账户额度…</div></section>
  <section><header class="rp-head"><h2>工作台用量</h2><div class="rp-filters"><button data-refresh-usage>刷新用量</button><select data-days aria-label="统计周期"><option value="7">近 7 天</option><option value="30" selected>近 30 天</option><option value="90">近 90 天</option><option value="365">近一年</option></select><select data-provider aria-label="供应商"></select><select data-model aria-label="模型"></select></div></header>
  <div data-summary></div><div data-usage-error role="status"></div><div data-activity></div><h3>按模型汇总</h3><div data-groups></div><h3>逐次调用</h3><div data-calls></div><footer class="rp-pages"><span data-count></span><button data-prev>上一页</button><button data-next>下一页</button></footer></section>`;
  const opts=(items,all,selected)=>'<option value="">'+all+'</option>'+items.map(x=>'<option value="'+esc(x.id)+'" '+(selected===x.id?'selected':'')+'>'+esc(x.name||x.id)+'</option>').join('');
  function identity() {
    q('h1').textContent=profile.nickname||'科研工作者';q('.rp-avatar').textContent=Array.from(profile.nickname||'研')[0];
    q('[data-bio]').textContent=profile.bio||'';q('[data-areas]').innerHTML=[...(profile.researchAreas||[]),...(profile.github_handle?['GitHub · '+profile.github_handle]:[])].map(x=>'<span>'+esc(x)+'</span>').join('');
  }
  async function loadProfile(){
    try {profile=(await request('/api/profile')).profile;identity();}
    catch(e){q('[data-profile-error]').textContent=e.message;}
  }
  const form=q('form');
  q('[data-edit]').onclick=async()=>{
    if(!profile) await loadProfile(); if(!profile)return;
    editing=true;form.hidden=false;
    for(const [key,val] of Object.entries({nickname:profile.nickname,github:profile.github_handle,areas:(profile.researchAreas||[]).join('，'),bio:profile.bio}))form.elements.namedItem(key).value=val||'';
    form.elements.nickname.focus();
  };
  q('[data-cancel]').onclick=()=>{editing=false;form.hidden=true;};
  form.onsubmit=async e=>{
    e.preventDefault();const data=new FormData(form),name=String(data.get('nickname')).trim();if(!name){form.elements.nickname.focus();return;}
    const save=form.querySelector('.rp-primary');save.disabled=true;
    try{profile=(await request('/api/profile','PUT',{nickname:name,bio:String(data.get('bio')).trim(),github_handle:String(data.get('github')).trim().replace(/^@/,''),researchAreas:[...new Set(String(data.get('areas')).split(/[,，、]/).map(x=>x.trim()).filter(Boolean))]})).profile;
      editing=false; form.hidden=true;identity();q('[data-profile-error]').textContent='资料已保存';}
    catch(err){q('[data-profile-error]').textContent=err.message;}finally{save.disabled=false;}
  };
  function meters(){
    const host=q('[data-quotas]');
    if(!quotas.accounts.length){host.textContent='尚无已配置的模型连接。可在「模型连接」中添加账户。';return;}
    host.className='rp-accounts';host.innerHTML=quotas.accounts.map(a=>`<article class="rp-account"><header><strong>${esc(a.name)}</strong>${a.plan?'<small>'+esc(prettyPlan(a.plan))+'</small>':''}</header>${a.lines.map(w=>`<div class="rp-meter"><div><span>${esc(w.label)}</span><b>${esc(w.value)}</b></div>${w.percent!=null?'<progress max="100" value="'+esc(w.percent)+'"></progress>':''}<small>${esc([w.detail,w.resetsAt?'重置于 '+instant(w.resetsAt):'',w.observedAt?'采样于 '+instant(w.observedAt):''].filter(Boolean).join(' · '))}</small></div>`).join('')}${a.message?'<p>'+esc(a.message)+'</p>':''}${a.observedAt?'<small>查询于 '+esc(instant(a.observedAt))+'</small>':''}</article>`).join('');
  }
  async function readQuotas(){
    const b=q('[data-quota-refresh]');if(b.disabled)return;b.disabled=true;b.textContent='正在查询…';
    try{quotas=await request('/api/analytics/account-quotas');meters();}
    catch(e){q('[data-quotas]').textContent=e.message;}finally{b.disabled=false;b.textContent='刷新额度';}
  }
  q('[data-quota-refresh]').onclick=readQuotas;
  function stat(label,value,note){return '<div><small>'+label+'</small><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></div>';}
  function table(head,rows){return '<div class="rp-scroll"><table><thead><tr>'+head.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(c=>'<tr>'+c.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
  function activity(){
    const map=new Map(ledger.activity.map(d=>[d.day,d]));
    const first=Date.parse(ledger.from),last=Date.parse(ledger.to);
    let cells='',active=0;
    // Calendar days use the same UTC+8 boundary as the ledger.
    for(let t=first;t<=last;t+=86400000) {
      const day=new Date(t+8*3600000).toISOString().slice(0,10),item=map.get(day);
      const total=(item?.calls||0)+(item?.actions||0); if(total)active++;
      const title=day+' · 模型调用 '+(item?.calls||0)+' · 科研操作 '+(item?.actions||0);
      cells+='<span data-level="'+(total===0?0:total<3?1:total<7?2:3)+'" title="'+title+'" aria-label="'+title+'"></span>';
    }
    q('[data-activity]').innerHTML='<div class="rp-activity-title"><strong>科研活动</strong><small>活跃 '+active+' 天 · 当前连续 '+ledger.streak+' 天 · 按 UTC+8 归日</small></div><div class="rp-grid '+(ledger.days<=30?'rp-short':'')+'">'+cells+'</div><div class="rp-scale"><small>'+new Date(first+8*3600000).toISOString().slice(0,10)+'</small><small>'+new Date(last+8*3600000).toISOString().slice(0,10)+'</small></div>';
  }
  function renderLedger(){
    const s=ledger.summary;page=ledger.page;
    q('[data-provider]').innerHTML=opts(ledger.providers,'全部供应商',provider);q('[data-model]').innerHTML=opts(ledger.models,'全部模型',model);
    q('[data-summary]').innerHTML=stat('模型调用',fmt(s.calls),'涉及课题 '+fmt(ledger.projectCount))+stat('已知 Token',fmt(s.tokens),'输入 '+fmt(s.input)+' / 输出 '+fmt(s.output))+stat('已报告费用',usd(s.cost),s.priced+' / '+s.calls+' 次有金额')+stat('平均模型耗时',duration(s.meanMs),'Token 数据不全 '+fmt(s.incomplete)+' 次');
    activity();
    q('[data-groups]').innerHTML=ledger.groups.length?table(['供应商 / 模型','调用','输入','输出','缓存读取','推理','已报告费用'],ledger.groups.map(g=>[
      '<b>'+esc(g.model)+'</b><small>'+esc(g.provider)+' · '+esc(channel(g.channel))+'</small>',fmt(g.calls),fmt(g.input),fmt(g.output),fmt(g.cached),fmt(g.reasoning),usd(g.cost)
    ])):'<p>当前范围还没有模型回报记录。</p>';
    q('[data-calls]').innerHTML=ledger.calls.map(c=>`<details class="rp-call"><summary><time>${esc(instant(c.time))}</time><strong>${esc(c.model||'模型未知')}</strong><span>${esc(c.project||'未关联课题')} · ${esc(stage(c.stage))}</span><b>${fmt(c.input==null&&c.output==null?null:(c.input??0)+(c.output??0))} Token</b></summary><dl>${[
      ['供应商',c.provider],['渠道',channel(c.channel)],['输入 Token',fmt(c.input)],['输出 Token',fmt(c.output)],['缓存读取 Token',fmt(c.cached)],['推理 Token',fmt(c.reasoning)],['模型耗时',duration(c.ms)],['已报告费用',usd(c.cost)],['推理强度',c.effort||'默认'],['数据来源',({provider_reported:'服务端或 CLI 回报',unknown:'未上报',local_estimate:'本机估算'})[c.source]||c.source],['运行结果',({succeeded:'已完成',completed:'已完成',failed:'失败',cancelled:'已停止',running:'运行中'})[c.status]||c.status],['运行编号',c.run_id]
    ].map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v??'—')+'</dd></div>').join('')}</dl></details>`).join('')||'<p>模型调用返回后，明细会出现在这里。</p>';
    q('[data-count]').textContent='共 '+s.calls+' 条 · '+page+' / '+ledger.pages+' 页';
    q('[data-prev]').disabled=page<=1;q('[data-next]').disabled=page>=ledger.pages;
  }
  async function readUsage(){
    const version=++scopeVersion;q('[data-usage-error]').textContent='';
    try{
      const res=await request('/api/analytics/model-usage?'+new URLSearchParams({days,provider,model,page}));
      if(version!==scopeVersion)return;ledger=res;renderLedger();
    }catch(e){if(version===scopeVersion){q('[data-usage-error]').textContent=e.message;for(const el of ['summary','activity','groups','calls','count'])q('[data-'+el+']').replaceChildren();q('[data-prev]').disabled=q('[data-next]').disabled=true;}}
  }
  q('[data-refresh-usage]').onclick=readUsage;
  q('[data-days]').onchange=e=>{days=e.target.value;provider='';model='';page=1;readUsage();};
  q('[data-provider]').onchange=e=>{provider=e.target.value;model='';page=1;readUsage();};
  q('[data-model]').onchange=e=>{model=e.target.value;page=1;readUsage();};
  q('[data-prev]').onclick=()=>{page--;readUsage();};q('[data-next]').onclick=()=>{page++;readUsage();};
  loadProfile();readUsage();readQuotas();
  return {refresh:()=>{if(!editing)loadProfile();readUsage();}};
};
