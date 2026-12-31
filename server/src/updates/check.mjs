import {readFile} from 'node:fs/promises';
import {createPublicKey, verify} from 'node:crypto';

export const APP_VERSION = '3.8.1';
const bundle = 'com.researchagent.workbench.macos';
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function isNewer(candidate, current) {
  const newer = candidate.split('.').map(Number);
  const older = current.split('.').map(Number);
  for (let i = 0; i < newer.length; i++) {
    if (newer[i] !== older[i]) return newer[i] > older[i];
  }
  return false;
}

// The release host supplies a detached signature over the exact payload bytes.
// Return the signed envelope so a future native updater can verify it independently.
export async function checkUpdate(currentVersion, config = process.env) {
  const base = {schema:1, currentVersion, platform:'macos', arch:'arm64', channel:'stable'};
  if (!versionPattern.test(currentVersion)) return {status:400, body:{error:'版本格式应为主版本.次版本.修订号'}};
  const manifest = config.WORKBENCH_UPDATE_MANIFEST;
  const keyFile = config.WORKBENCH_UPDATE_PUBLIC_KEY;
  if (!manifest && !keyFile) return {status:200, body:{...base, state:'disabled'}};
  try {
    const envelope = JSON.parse(await readFile(manifest,'utf8'));
    const key = createPublicKey(await readFile(keyFile));
    if (key.asymmetricKeyType !== 'ed25519' || typeof envelope.payload !== 'string' || envelope.payload.length > 16384 ||
        typeof envelope.signature !== 'string' || envelope.signature.length !== 88) throw Error();
    const bytes = Buffer.from(envelope.payload,'base64');
    if (!verify(null,bytes,key,Buffer.from(envelope.signature,'base64'))) throw Error();
    const release = JSON.parse(bytes.toString('utf8'));
    const url = new URL(release.url);
    if (release.schema !== 1 || release.bundleId !== bundle || release.channel !== 'stable' ||
        release.platform !== 'macos' || release.arch !== 'arm64' || !versionPattern.test(release.version) ||
        url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !/^[0-9a-f]{64}$/.test(release.sha256) || !Number.isSafeInteger(release.size) || release.size <= 0) throw Error();
    if (!isNewer(release.version,currentVersion)) return {status:200, body:{...base, state:'current'}};
    return {status:200, body:{...base,state:'available',release,envelope:{payload:envelope.payload,signature:envelope.signature}}};
  } catch {
    return {status:503, body:{...base,state:'unavailable', error:'更新清单不可用或验签失败'}};
  }
}
