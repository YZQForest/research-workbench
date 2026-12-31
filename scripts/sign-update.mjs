// node scripts/sign-update.mjs VERSION DMG HTTPS_URL ED25519_PRIVATE_PEM > release.json
import {createHash,createPrivateKey,sign} from 'node:crypto';
import {readFileSync,createReadStream} from 'node:fs';

const [version, file, address, keyFile] = process.argv.slice(2);
if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version ?? '')) throw Error('请输入三段数字版本号');
const url = new URL(address);
if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('请指定安装包的 HTTPS 地址');
const key = createPrivateKey(readFileSync(keyFile));
if (key.asymmetricKeyType !== 'ed25519') throw Error('请使用 Ed25519 发布密钥');
const hash = createHash('sha256');
let size = 0;
for await (const chunk of createReadStream(file)) { size += chunk.length; hash.update(chunk); }
if (!size) throw Error('安装包为空');
const bytes = Buffer.from(JSON.stringify({schema:1,bundleId:'com.researchagent.workbench.macos',
  platform:'macos',arch:'arm64',channel:'stable',version,url:url.href,size,sha256:hash.digest('hex')}));
console.log(JSON.stringify({payload:bytes.toString('base64'),signature:sign(null,bytes,key).toString('base64')}));
