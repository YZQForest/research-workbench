import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
export function sessions(root){
 const dir=path.join(root,'assistant','conversations');
 fs.mkdirSync(dir,{recursive:true});
 const legacy=path.join(root,'assistant.json'),initial=path.join(dir,'previous.json');
 if(fs.existsSync(legacy)&&!fs.existsSync(initial))fs.renameSync(legacy,initial);
 const file=id=>{if(!/^(previous|[0-9a-f-]{36})$/.test(id))throw Error('无效会话');return path.join(dir,id+'.json')};
 const read=id=>JSON.parse(fs.readFileSync(file(id),'utf8'));
 return {
 list:()=>fs.readdirSync(dir).filter(n=>/^(previous|[0-9a-f-]{36})\.json$/.test(n)).map(n=>{const id=n.slice(0,-5),history=read(id);return {id,title:String(history[0]||'新对话').replace(/^用户[:：]/,'').slice(0,40),time:fs.statSync(file(id)).mtimeMs}}).sort((a,b)=>b.time-a.time),
 read,append:(id,question,answer)=>{id=id||randomUUID();const dest=file(id),history=fs.existsSync(dest)?read(id):[];history.push('用户：'+question,'助手：'+answer);const temp=dest+'.tmp';fs.writeFileSync(temp,JSON.stringify(history),{mode:0o600});fs.renameSync(temp,dest);return {id,history}}
 };
}
