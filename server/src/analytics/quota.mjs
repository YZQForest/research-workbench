import {APP_VERSION} from '../updates/check.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {findCodexBinary} from '../providers/codex-discovery.mjs';
import {numberOrNull} from '../providers/usage.mjs';

export function readCodexLimits(binary=findCodexBinary()) {
  if (!binary) throw Error('未找到 Codex');
  return new Promise((resolve,reject)=>{
    const child=spawn(binary,['app-server','--listen','stdio://'],{stdio:['pipe','pipe','ignore']});
    const lines=createInterface({input:child.stdout});
    const timer=setTimeout(()=>finish(Error('Codex 额度查询超时')),12000);
    let done=false;
    function finish(error,value) {
      if(done) return;
      done=true; clearTimeout(timer); lines.close(); child.stdin.end(); child.kill();
      if(error) reject(error); else resolve(value);
    }
    const send = message => child.stdin.write(JSON.stringify(message)+'\n');
    child.on('error',err=>finish(err)); child.stdin.on('error',err=>finish(err));
    child.on('close',()=>finish(Error('Codex 额度服务已退出')));
    lines.on('line',line=>{
      let msg; try {msg=JSON.parse(line);} catch{return;}
      if (msg.id!==1 && msg.id!==2) return;
      if(msg.error) return finish(Error('Codex 未提供当前账户的额度，请检查本机登录状态'));
      if(msg.id===1) {
        send({method:'initialized'});
        send({id:2,method:'account/rateLimits/read',params:{excludeResetCreditDetails:true}});
      } else finish(null,msg.result);
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'research_workbench',version:APP_VERSION},capabilities:{}}});
  });
}

export function codexMeters(result) {
  const buckets = Object.values(result?.rateLimitsByLimitId || {});
  if (!buckets.length && result?.rateLimits) buckets.push(result.rateLimits);
  const lines=[];
  let plan='';
  for (const bucket of buckets) {
    plan ||= bucket.planType || '';
    const id=bucket.limitName || bucket.limitId || 'Codex';
    const label=id.toLowerCase()==='codex' ? 'Codex' : id;
    for (const [key,window] of [['主窗口',bucket.primary],['次窗口',bucket.secondary]]) {
      if(!window || numberOrNull(window.usedPercent)===null) continue;
      const minutes=window.windowDurationMins;
      const duration=minutes ? (minutes%1440===0 ? minutes/1440+' 天' : minutes%60===0 ? minutes/60+' 小时' : minutes+' 分钟') : key;
      const left=Math.max(0,100-window.usedPercent);
      lines.push({label:label+' · '+duration,value:'剩余 '+left+'%',percent:left,detail:'已用 '+window.usedPercent+'%',
        resetsAt:window.resetsAt ? new Date(window.resetsAt*1000).toISOString() : null});
    }
    if(bucket.credits?.unlimited || bucket.credits?.balance!=null)
      lines.push({label:label+' · 积分',value:bucket.credits.unlimited ? '不限量' : String(bucket.credits.balance)});
  }
  return {plan,lines};
}

export function balanceMeters(id,data) {
  if(id==='prov_deepseek_api') return (Array.isArray(data?.balance_infos) ? data.balance_infos : []).filter(v=>v?.total_balance!=null).map(v=>({
    label:[v.currency,'账户余额'].filter(Boolean).join(' '),value:String(v.total_balance),
    detail:[v.topped_up_balance!=null ? '充值余额 '+v.topped_up_balance : '',v.granted_balance!=null ? '赠送余额 '+v.granted_balance : ''].filter(Boolean).join(' · ')
  }));
  const v=data?.data;
  if(!v || v.available_balance==null) return [];
  return [{label:[v.currency,'账户余额'].filter(Boolean).join(' '),value:String(v.available_balance),detail:[
    v.cash_balance!=null ? '现金余额 '+v.cash_balance : '',v.voucher_balance!=null ? '代金券 '+v.voucher_balance : ''
  ].filter(Boolean).join(' · ')}];
}

export class AccountQuotas {
  constructor(db,manager) { this.db=db; this.manager=manager; this.pending=null; }
  async read() {
    if(this.pending) return this.pending;
    this.pending=this.collect().finally(()=>{ this.pending=null; });
    return this.pending;
  }
  async collect() {
    const active=this.manager.listProviders().filter(p=>p.enabled && !['needs_config','unavailable','needs_login'].includes(p.status));
    return {accounts:await Promise.all(active.map(async p=>{
      const row={name:p.name,id:p.id,observedAt:null,plan:'',lines:[],message:''};
      const saved=this.db.db.prepare('SELECT * FROM model_rate_headers WHERE provider_id=? ORDER BY observed_at DESC').all(p.id);
      for(const snapshot of saved) {
        for(const w of JSON.parse(snapshot.windows_json)) row.lines.push({label:snapshot.model_id+' · '+w.label,
          value:(w.remaining??'—')+' / '+(w.limit??'—'),detail:'剩余 / 上限'+(w.reset?' · 重置 '+w.reset:''),observedAt:snapshot.observed_at});
      }
      try {
        if(p.id==='prov_codex_local_sub') {
          const response=codexMeters(await readCodexLimits());
          row.plan=response.plan;row.lines.push(...response.lines);
        } else if(['prov_deepseek_api','prov_moonshot_api'].includes(p.id)) {
          const key=this.manager.localKey(p);
          if(!key) throw Error('当前服务无法读取该连接的凭据');
          const url=p.id==='prov_deepseek_api'?'https://api.deepseek.com/user/balance':'https://api.moonshot.cn/v1/users/me/balance';
          const res=await fetch(url,{headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(8000)});
          if(!res.ok) throw Error('账户余额查询返回 HTTP '+res.status);
          row.lines.unshift(...balanceMeters(p.id,await res.json()));
        } else {
          row.message=saved.length?'速率窗口为该模型最近一次响应时的快照。':'此连接尚无可读取的余额或速率快照。';
          return row;
        }
        row.observedAt=new Date().toISOString();
        if(!row.lines.length) row.message='账户未返回可显示的额度窗口。';
      } catch(error) { row.message='额度暂不可用。'+(error.name==='TimeoutError'?'请求超时':error.message); }
      return row;
    }))};
  }
}
