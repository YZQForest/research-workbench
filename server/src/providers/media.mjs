import {mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {mediaChannel,generationKind} from './media-capabilities.mjs';

const jsonPost=value=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
async function remoteFile(address){
 const url=new URL(address);
 if(url.protocol!=='https:' || url.username || url.password || !url.hostname.includes('.') || /^[\d.]+$/.test(url.hostname) || /\.(?:local|localhost|internal)$/.test(url.hostname))throw Error('供应商返回了无效的下载地址');
 const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(120000)});
 if(!response.ok)throw Error('下载生成文件失败：HTTP '+response.status);
 return Buffer.from(await response.arrayBuffer());
}
export async function mediaRequest(manager,db,root,body){
 const p=manager.listProviders().find(v=>v.id===body.provider && v.enabled);
 const key=p && manager.localKey(p);
 if(!key)throw Error('请先连接或解锁此渠道');
 const channel=mediaChannel(p), base=p.base_url.replace(/\/$/,'');
 async function call(path,opts={}){
   const origin=channel==='dash'?new URL(base).origin:base;
   const response=await fetch(origin+path,{...opts,headers:{Authorization:'Bearer '+key,...opts.headers},redirect:'error',signal:AbortSignal.timeout(180000)});
   if(!response.ok){const detail=await response.json().catch(()=>({}));throw Error(p.name+' HTTP '+response.status+' '+String(detail.error?.message || detail.message || '').slice(0,240))}
   return response;
 }
 const dir=join(root,'media');await mkdir(dir,{recursive:true});
 if(body.job){
   const job=db.prepare('SELECT * FROM media_jobs WHERE id=? AND provider=?').get(body.job,p.id);
   if(!job)throw Error('未找到该视频任务');
   if(job.file)return {file:job.file,status:'completed'};
   const id=encodeURIComponent(job.remote_id);
   const route=channel==='ark'?'/contents/generations/tasks/'+id:'/videos/'+id;
   const info=await (channel==='silicon'?await call('/video/status',jsonPost({requestId:job.remote_id})):await call(route)).json();
   const status=({succeeded:'completed',Succeed:'completed',InQueue:'queued',InProgress:'in_progress',Failed:'failed',expired:'failed',canceled:'cancelled'})[info.status] || info.status;
   if(status!=='completed')return {job:job.id,status};
   let bytes;
   if(channel==='ark'||channel==='silicon')bytes=await remoteFile(info.content?.video_url || info.results?.videos?.[0]?.url);
   else {
     let content=route+'/content';
     if(channel==='router'){
       const url=new URL(info.unsigned_urls[0]);
       if(url.origin!==new URL(base).origin || !url.pathname.startsWith(new URL(base).pathname+'/videos/'))throw Error('供应商返回了非本渠道下载地址');
       content=url.pathname.slice(new URL(base).pathname.length)+url.search;
     }
     bytes=Buffer.from(await(await call(content)).arrayBuffer());
   }
   const file=join(dir,job.id+'.mp4'),tmp=file+'.'+randomUUID();
   try{await writeFile(tmp,bytes);await rename(tmp,file)}finally{await rm(tmp,{force:true})}
   db.prepare('UPDATE media_jobs SET file=? WHERE id=?').run(file,job.id);
   return {status:'completed',file};
 }
 const model=(p.quota?.inventory || p.models).find(m=>m.id===body.model);
 if(!model || !['image','video'].includes(body.kind) || generationKind(p,model)!==body.kind)throw Error('该模型不支持此生成任务');
 const prompt=String(body.prompt||'').trim();if(!prompt)throw Error('请输入生成要求');
 const args={model:model.id,prompt};
 if(body.kind==='image'){
   let route='/images/generations', input=args;
   if(channel==='dash'){route='/api/v1/services/aigc/multimodal-generation/generation';input={model:model.id,input:{messages:[{role:'user',content:[{text:prompt}]}]}}}
   if(channel==='ark')input={...args,response_format:'b64_json',size:'2K'};
   if(channel==='silicon')input={...args,image_size:'1024x1024'};
   if(channel==='router'){
     route=model.dedicated?'/images':'/chat/completions';
     if(!model.dedicated)input={model:model.id,messages:[{role:'user',content:prompt}],modalities:model.outputs};
   }
   const data=await(await call(route,jsonPost(input))).json();
   const item=data.data?.[0] || data.images?.[0] || {};
   const ref=item.url || data.output?.choices?.[0]?.message?.content?.find(x=>x.image)?.image || data.choices?.[0]?.message?.images?.[0]?.image_url?.url;
   let bytes;
   if(item.b64_json)bytes=Buffer.from(item.b64_json,'base64');
   else if(ref?.startsWith('data:image/') && ref.includes(';base64,'))bytes=Buffer.from(ref.split(';base64,')[1],'base64');
   else if(ref && ['silicon','dash','ark','router'].includes(channel))bytes=await remoteFile(ref);
   if(!bytes?.length)throw Error('渠道未返回生成的图片');
   const ext=bytes[0]===255 && bytes[1]===216?'jpg':bytes.toString('ascii',8,12)==='WEBP'?'webp':item.media_type==='image/svg+xml'?'svg':'png';
   const file=join(dir,randomUUID()+'.'+ext);await writeFile(file,bytes);return {status:'completed',file};
 }
 let route='/videos',options;
 if(channel==='ark'){route='/contents/generations/tasks';options=jsonPost({model:model.id,content:[{type:'text',text:prompt}]})}
 else if(channel==='silicon'){route='/video/submit';options=jsonPost({...args,duration:5,resolution:'480p',ratio:'16:9'})}
 else if(channel==='router')options=jsonPost(args);
 else {const form=new FormData();for(const [k,v] of Object.entries(args))form.set(k,v);options={method:'POST',body:form}}
 const info=await(await call(route,options)).json(),remote=info.id || info.requestId;
 if(typeof remote!=='string')throw Error('视频接口未返回任务编号');
 const id=randomUUID();db.prepare('INSERT INTO media_jobs(id,provider,remote_id) VALUES(?,?,?)').run(id,p.id,remote);
 return {job:id,status:info.status||'queued'};
}
