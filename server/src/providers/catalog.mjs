import {generationKind,mediaChannel} from './media-capabilities.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));

export function providerCredential(provider, localKey) {
  const preset = registeredProfile(provider);
  if (preset) {
    if (provider.base_url !== preset.base || provider.credential_ref !== 'env:' + preset.env) return undefined;
    return localKey || process.env[preset.env];
  }
  if (provider.id.startsWith('compatible_')) return undefined;
  const env = /^env:(WORKBENCH_[A-Z0-9_]+_API_KEY)$/.exec(provider.credential_ref || '');
  return env && process.env[env[1]];
}

export async function discoverModels(provider, key, fetcher = fetch, inventory = []) {
  const anthropic = provider.vendor === 'Anthropic';
  const headers = anthropic ? {'x-api-key':key, 'anthropic-version':'2023-06-01'} : {Authorization:'Bearer ' + key};
  const url = new URL(provider.base_url + '/models');
  if (anthropic) url.searchParams.set('limit','100');
  const models = new Map();
  const seen = new Set();
  do {
    const response = await fetcher(url, {headers, redirect:'error', signal:AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error(provider.name + ' 无法读取模型（HTTP ' + response.status + '），请检查密钥、服务地区及账户权限。');
    const page = await response.json();
    for (const item of page.data || []) {
      if(typeof item.id !== 'string')continue;
      inventory.push({outputs:item.architecture?.output_modalities || [],endpoints:Array.isArray(item.supported_endpoints)?item.supported_endpoints:[],id:provider.vendor==='Google'?item.id.replace(/^models\//,''):item.id,name:item.display_name||item.name||item.id});
      if(generationKind(provider,inventory.at(-1)) || item.capabilities?.completion_chat===false || (item.supported_endpoints?.length && item.supported_endpoints.every(e=>['/v1/images/generations','/images/generations','image-generation','/v1/videos','/videos','video-generation'].includes(e))))continue;
      const id = provider.vendor==='Google' ? item.id.replace(/^models\//, '') : item.id;
      if (/embedding|embed-|rerank|moderation|transcri|realtime|audio|tts|image|whisper|dall-e|imagen|veo-|sora-|computer-use|deep-research|^codex-|^babbage|^davinci/i.test(id)) continue;
      if (provider.vendor === 'OpenAI' && !/^(gpt-|chatgpt-|o\d)/.test(id)) continue;
      const levels=item.capabilities?.thinking?.supported_levels || item.thinking?.supported_levels || item.supported_reasoning_levels;
      const declared=Array.isArray(levels)?levels.map(r=>r?.effort || r).filter(r=>['none','minimal','low','medium','high','xhigh','max','ultra'].includes(r)):[];
      const efforts=mediaChannel(provider)==='router' && item.supported_parameters?.includes('reasoning')?['low','medium','high']:declared;
      models.set(id, {id,...(efforts.length?{efforts}:{}),name:item.display_name || item.name || id});
    }
    if (!anthropic || !page.has_more || !page.last_id || seen.has(page.last_id)) break;
    seen.add(page.last_id);
    url.searchParams.set('after_id',page.last_id);
  } while (true);
  if(mediaChannel(provider)==='router'){
    await addRouterMedia(provider,inventory,headers,fetcher);
    for(const m of inventory)if(generationKind(provider,m))models.delete(m.id);
  }
  if (!models.size && !inventory.length) throw new Error('该账户没有返回可用于科研任务的文本模型。');
  return [...models.values()].sort((a,b) => a.name.localeCompare(b.name));
}

export function compatibleProfile(name, address) {
  if (!name?.trim()) throw new Error('请输入供应商名称。');
  const url = new URL(address);
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error('请输入 HTTPS 接口根地址，本机服务也可以使用 HTTP。');
  const base = url.href.replace(/\/+$/, '');
  const tag = createHash('sha256').update(base).digest('hex').slice(0,16);
  return {id:'compatible_' + tag, name:name.trim(), vendor:'OpenAI-compatible', base, env:'WORKBENCH_' + tag.toUpperCase() + '_API_KEY'};
}

export function registeredProfile(provider) {
  const preset = catalog.find(entry => entry.id === provider.id);
  if (preset) return preset;
  if (provider.id.startsWith('compatible_')) {
    const entry = compatibleProfile(provider.name,provider.base_url);
    if (entry.id === provider.id) return entry;
  }
}

export async function addRouterMedia(provider,inventory,headers={},fetcher=fetch){
    const byId=new Map(inventory.map(m=>[m.id,m]));
    for(const kind of ['image','video']){
      const response=await fetcher(provider.base_url+'/'+kind+'s/models',{headers,redirect:'error',signal:AbortSignal.timeout(12000)});
      if(!response.ok)continue;
      for(const item of (await response.json()).data || []){
        if(!item.id)continue;
        const inputs=(item.input_modalities || []).map(m=>m.type || m);
        const minRefs=item.supported_parameters?.input_references?.min || 0;
        const record={...byId.get(item.id),id:item.id,name:item.name || item.id,outputs:[kind],dedicated:true,textGeneration:inputs.includes('text') && !minRefs};
        byId.set(item.id,record);

      }
    }
    inventory.splice(0,inventory.length,...byId.values());
}
