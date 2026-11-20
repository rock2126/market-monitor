import {rpcQuery,diagnosticText} from './metarpc-tools.js';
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
  const details=[panel.dataset.provider==='metarpc'?'MetaRPC · '+state.message:state.configured?state.message:state.setupRequired==='account-provisioning'?'MetaApi 正在校验并创建交易账户，尚未返回账户 ID':state.setupRequired==='server-profile'?'MetaApi 自动识别未成功，等待 servers.dat 服务器文件':'等待配置 MetaApi Token 与托管账户'];
  if(state.catalogCount)details.push(`可选择 ${state.catalogCount} 个品种`);
  if(state.lastQuoteAt)details.push(`最近源端报价 ${new Date(state.lastQuoteAt).toLocaleString('zh-CN')}`);
  if(state.streaming&&state.lastReceivedAt)details.push(`最近接收 ${new Date(state.lastReceivedAt).toLocaleTimeString('zh-CN')}`);
  if(state.syncError)details.push(`合约同步：${state.syncError}`);
  for(const [symbol,message] of Object.entries(state.symbolErrors||{}))details.push(`${symbol}：${message}`);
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
