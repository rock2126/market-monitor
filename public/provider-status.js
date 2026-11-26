import {rpcQuery,diagnosticText} from './metarpc-tools.js';

const comparisonCategories={forex:'外汇',metal:'贵金属',crypto:'加密货币',index:'指数',energy:'能源',stock:'股票'};
function displayComparisonId(value){
 if(typeof value!=='string'||!value.startsWith('compare:'))return undefined;
 let current=value.slice('compare:'.length);
 for(let attempt=0;attempt<4;attempt++){
  try{
   const tuple=JSON.parse(current);
   if(Array.isArray(tuple)&&tuple.length===5&&typeof tuple[0]==='string'&&typeof tuple[1]==='string'&&tuple[1].trim()){
    const family=tuple[0].split(':',1)[0],quote=tuple[2]===null?undefined:typeof tuple[2]==='string'?tuple[2]:undefined;
    const expiry=tuple[3]===null?undefined:typeof tuple[3]==='string'?tuple[3]:undefined;
    const strike=tuple[4]===null?undefined:typeof tuple[4]==='string'||typeof tuple[4]==='number'?tuple[4]:undefined;
    if(quote===undefined&&tuple[2]!==null||expiry===undefined&&tuple[3]!==null||strike===undefined&&tuple[4]!==null)return undefined;
    return [tuple[1],comparisonCategories[family]??family,quote,expiry&&`到期 ${expiry}`,strike!==undefined&&`行权价 ${strike}`].filter(Boolean).join(' · ');
   }
  }catch{/* Continue with another URL-decoding layer. */}
  try{const decoded=decodeURIComponent(current);if(decoded===current)return undefined;current=decoded;}catch{return undefined;}
 }
 return undefined;
}
function readableStatusText(value){
 if(typeof value!=='string')return String(value??'');
 return value.replace(/compare:[A-Za-z0-9%_.!~*'()\-]+/g,id=>displayComparisonId(id)??'未知品种');
}
export function initProviderStatuses(sources){
 const container=document.getElementById('provider-statuses');
 const panels=sources.filter(s=>s.metaApi||s.provider==='metarpc'||s.id==='lexapp').map(source=>{
  const panel=document.createElement('section');panel.className='provider-status';panel.dataset.metaapiSource=source.id;panel.dataset.provider=source.provider??'metaapi';panel.setAttribute('role','status');
  const title=document.createElement('b');title.textContent=source.name;
  const label=document.createElement('span');label.dataset.providerLabel='';label.textContent='读取连接状态…';
  const detail=document.createElement('span');detail.dataset.providerDetail='';
  panel.append(title,label,detail);
  if(source.provider==='metarpc'){
   const btn=document.createElement('button'),out=document.createElement('small');btn.textContent='连接与容量';out.setAttribute('role','status');
   btn.onclick=async()=>{btn.disabled=true;out.textContent='读取中…';
    try{out.textContent=diagnosticText(await rpcQuery('diagnostics',{source:source.id}));}catch(e){out.textContent=e.message;}finally{btn.disabled=false;}
   };panel.append(btn,out);
  }
  container.append(panel);return panel;
 });
const labels={idle:'待订阅',unconfigured:'等待配置','awaiting-account':'账户创建中','awaiting-profile':'等待服务器配置','awaiting-deployment':'等待托管部署',connecting:'连接中',connected:'账户已连接',partial:'部分可用',error:'连接异常',stopped:'已停止'};
async function refresh(panel){
 try{
  const isApp=panel.dataset.metaapiSource==='lexapp';
  const response=await fetch(isApp?'/api/providers/lexapp/status':'/api/providers/'+panel.dataset.provider+'/status?source='+encodeURIComponent(panel.dataset.metaapiSource),{cache:'no-store'});
  if(!response.ok)throw new Error('无法读取连接状态');
  const state=await response.json();
  const phase=state.configured?state.phase:state.setupRequired==='account-provisioning'?'awaiting-account':state.setupRequired==='server-profile'?'awaiting-profile':'unconfigured';
  panel.dataset.phase=phase;
  panel.querySelector('[data-provider-label]').textContent=isApp&&phase==='connected'?'推送已连接':labels[phase]||phase;
  const details=[panel.dataset.provider==='metarpc'?'MetaRPC · '+readableStatusText(state.message):state.configured?readableStatusText(state.message):state.setupRequired==='account-provisioning'?'MetaApi 正在校验并创建交易账户，尚未返回账户 ID':state.setupRequired==='server-profile'?'MetaApi 自动识别未成功，等待 servers.dat 服务器文件':'等待配置 MetaApi Token 与托管账户'];
  if(state.catalogCount)details.push(`可选择 ${state.catalogCount} 个品种`);
  if(state.lastQuoteAt)details.push(`最近源端报价 ${new Date(state.lastQuoteAt).toLocaleString('zh-CN')}`);
  if(state.streaming&&state.lastReceivedAt)details.push(`最近接收 ${new Date(state.lastReceivedAt).toLocaleTimeString('zh-CN')}`);
  if(state.syncError)details.push(`合约同步：${readableStatusText(state.syncError)}`);
  for(const [symbol,message] of Object.entries(state.symbolErrors||{}))details.push(`${readableStatusText(symbol)}：${readableStatusText(message)}`);
  if(state.streaming&&state.configured)details.push(state.connected?state.upstreamMerged?'App WebSocket 推送 · 源端合并更新':`源端 WebSocket 推送 · ${state.perTickEnabled?'每 tick 推送':state.upstreamIntervalMs!=null?'上游账户间隔 '+state.upstreamIntervalMs/1000+' 秒':'等待上游频率确认'}`:phase==='idle'?'选择品种后接收实时推送':'实时订阅连接中');
  else if(['connected','partial'].includes(phase))details.push('REST 定时读取');
  panel.querySelector('[data-provider-detail]').textContent=details.join(' · ');
 }catch{
  panel.dataset.phase='error';
  panel.querySelector('[data-provider-label]').textContent='状态读取失败';
  panel.querySelector('[data-provider-detail]').textContent='稍后自动重试';
 }
}
Promise.allSettled(panels.map(refresh));setInterval(()=>Promise.allSettled(panels.map(refresh)),5000);

}
