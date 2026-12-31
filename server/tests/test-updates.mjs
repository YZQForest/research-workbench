import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWorkbenchServer} from '../src/index.mjs';
import {checkUpdate} from '../src/updates/check.mjs';

test('后台更新从发布脚本到 HTTP 端点验证签名、版本与安装包摘要',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'rwb-update-test-'));
  const manifest=join(dir,'release.json'), publicPath=join(dir,'public.pem'), privatePath=join(dir,'private.pem');
  const previous=[process.env.WORKBENCH_UPDATE_MANIFEST,process.env.WORKBENCH_UPDATE_PUBLIC_KEY];
  const app=createWorkbenchServer({dataDir:dir,port:0});
  try {
    const {port}=await app.start();
    const url='http://127.0.0.1:'+port+'/api/updates/check';
    delete process.env.WORKBENCH_UPDATE_MANIFEST; delete process.env.WORKBENCH_UPDATE_PUBLIC_KEY;
    const query=async v=>(await fetch(url+'?version='+encodeURIComponent(v))).json();
    assert.equal((await query('3.5.0')).state,'disabled');
    assert.equal((await fetch(url+'?version=bad')).status,400);
    const kp=generateKeyPairSync('ed25519');
    writeFileSync(publicPath,kp.publicKey.export({type:'spki',format:'pem'}));
    writeFileSync(privatePath,kp.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    const dmg=join(dir,'release.dmg');writeFileSync(dmg,'test package');
    const script=fileURLToPath(new URL('../../scripts/sign-update.mjs',import.meta.url));
    writeFileSync(manifest,execFileSync(process.execPath,[script,'3.10.0',dmg,'https://example.org/release.dmg',privatePath]));
    process.env.WORKBENCH_UPDATE_MANIFEST=manifest;process.env.WORKBENCH_UPDATE_PUBLIC_KEY=publicPath;
    const available=await query('3.9.0');assert.equal(available.state,'available');
    assert.equal(available.release.sha256,createHash('sha256').update(readFileSync(dmg)).digest('hex'));
    assert.equal(available.release.size,12);assert.ok(available.envelope.signature);
    assert.equal((await query('3.10.0')).state,'current');assert.equal((await query('4.0.0')).state,'current');
    const tampered={...available.envelope,payload:Buffer.from('changed').toString('base64')};
    writeFileSync(manifest,JSON.stringify(tampered));assert.equal((await fetch(url)).status,503);
    assert.equal((await checkUpdate('3.5.0',{WORKBENCH_UPDATE_PUBLIC_KEY:publicPath})).status,503);
  } finally {
    for(const [i,name] of ['WORKBENCH_UPDATE_MANIFEST','WORKBENCH_UPDATE_PUBLIC_KEY'].entries()){
      if(previous[i]===undefined) delete process.env[name];else process.env[name]=previous[i];
    }
    await app.stop();rmSync(dir,{recursive:true,force:true});
  }
});
