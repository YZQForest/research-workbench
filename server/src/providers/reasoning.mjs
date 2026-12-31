export function effortChoices(provider,model){
  if(!model)return [];
  if(provider.channel_type==='subscription' || provider.vendor==='OpenAI' || provider.vendor==='DeepSeek' || provider.id.startsWith('compatible_')){
    if(model.efforts?.length)return model.efforts;
    if(provider.vendor==='DeepSeek' && /^(deepseek-v4|deepseek-flash)/.test(model.id))return ['none','low','high','max'];
    if(provider.vendor==='OpenAI' && /^(o[134](?:-|$)|gpt-5(?:[.-]|$))/.test(model.id) && !/chat|search|pro|codex/.test(model.id))return ['low','medium','high'];
  }
  return [];
}
export function effortParams(provider,effort){
  if(!effort)return {};
  if(provider.vendor==='DeepSeek')return effort==='none'?{thinking:{type:'disabled'}}:{thinking:{type:'enabled'},reasoning_effort:effort};
  if(provider.base_url==='https://openrouter.ai/api/v1')return {reasoning:{effort}};
  return {reasoning_effort:effort};
}
