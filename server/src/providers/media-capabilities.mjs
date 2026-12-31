// Protocols are selected by the configured endpoint, so reseller names remain intact.
export function mediaChannel(provider) {
  let host;
  try {host=new URL(provider.base_url).hostname} catch {return ''}
  return ({'ark.cn-beijing.volces.com':'ark','api.siliconflow.cn':'silicon','api.siliconflow.com':'silicon','dashscope.aliyuncs.com':'dash','openrouter.ai':'router'})[host] || 'compatible';
}

export function generationKind(provider, model) {
  const channel=mediaChannel(provider), id=model.id, outputs=model.outputs || [];
  if(channel==='ark'){
    if(/^doubao-seedream-/.test(id))return 'image';
    if(/^doubao-seedance-/.test(id) && !/i2v/.test(id))return 'video';
    return '';
  }
  if(channel==='dash')return /^(?:qwen-image-[23]\.|wan2\.7-image|z-image-turbo)/.test(id) && !/edit/.test(id)?'image':'';
  if(channel==='silicon'){
    if(id==='MiniMaxAI/MiniMax-H3')return 'video';
    return ['OpenMOSS-Team/MOSS-Image','Tongyi-MAI/Z-Image-Turbo','Tongyi-MAI/Z-Image','Qwen/Qwen-Image','Kwai-Kolors/Kolors'].includes(id)?'image':'';
  }
  if(channel==='router'){
    if(['tbc/mischief-1','runway/aleph-2'].includes(id) || model.textGeneration===false || /(?:edit|upscale|avatar|motion-control)/i.test(id))return '';
    if(outputs.includes('video'))return 'video';
    if(outputs.includes('image'))return 'image';
    return '';
  }
  const endpoints=model.endpoints || [];
  if(endpoints.some(x=>['/v1/images/generations','/images/generations','image-generation'].includes(x)) || provider.vendor==='OpenAI' && /^gpt-image-/.test(id))return 'image';
  if(endpoints.some(x=>['/v1/videos','/videos','video-generation'].includes(x)) || provider.vendor==='OpenAI' && /^sora-2(?:-|$)/.test(id))return 'video';
  return '';
}
