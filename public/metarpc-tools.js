const yes=v=>v==null?'未知':v?'是':'否';
export function diagnosticText(d){
 const problem=d.lastSubscriptionError;
 return [d.source,'终端在线 '+yes(d.terminalAlive),'API 在线 '+yes(d.apiAlive),'已连券商 '+yes(d.brokerConnected),
  d.stateEvent?'最近状态推送 '+new Date(d.stateEvent.at).toLocaleTimeString():null,
  d.symbol?d.symbol+' 已同步 '+yes(d.synchronized):null,
  d.symbol?'Worker 最近接收 '+(d.lastTickReceived?new Date(d.lastTickReceived).toLocaleTimeString():'暂无记录'):null,
  '后台计划 '+(d.planned??'—'),'监控订阅目标 '+(d.active??'—'),'Market Watch '+(d.marketWatch??'—')+'（默认上限 50）',
  problem?'最近订阅错误 '+problem.code+' · '+new Date(problem.at).toLocaleTimeString():null,...(d.errors??[])].filter(Boolean).join(' · ');
}
export async function rpcQuery(operation,params,signal){
 const response=await fetch('/api/metarpc/'+operation+'?'+new URLSearchParams(params),{signal,cache:'no-store'});
 const d=await response.json();if(!response.ok)throw Error(d.error||'MetaRPC 查询失败');return d;
}
export function contractTools(row,remote,signal){
 const section=document.getElementById('rpc-tools');section.hidden=!remote;
 if(!remote)return;
 const params={source:row.source,symbol:row.symbol};
 const form=section.querySelector('form');form.reset();
 form.elements.volume.min=row.volumeMin??'any';form.elements.volume.step=row.volumeStep??'any';
 if(row.volumeMax)form.elements.volume.max=row.volumeMax;else form.elements.volume.removeAttribute('max');
 const output=section.querySelector('output');output.textContent='';
 for(const btn of section.querySelectorAll('[data-operation]')){
  const target=btn.parentElement.querySelector('[role=status]');target.textContent='';btn.disabled=false;
  btn.onclick=async()=>{
   btn.disabled=true;target.textContent='读取中…';
   try{
    const action=btn.dataset.operation,d=await rpcQuery(action,params,signal);
    if(signal.aborted)return;
    if(action==='diagnostics')target.textContent=diagnosticText(d);
    if(action==='economics')target.textContent='最小变动 '+(d.tickSize??'—')+' · 每手盈利方向 '+(d.profitValue??'—')+' '+d.currency+' / 跳 · 亏损方向 '+(d.lossValue??'—')+' '+d.currency+' / 跳';
    if(action==='depth'){
     if(!d.rows.length){target.textContent='该券商当前未返回该品种的盘口档位';return;}
     const table=document.createElement('table');
     for(const values of [['方向','价格','数量'],...d.rows.map(r=>[String(r.side).replace(/^.*BOOK_TYPE_/,'').replace('BUY','买').replace('SELL','卖'),r.price,r.volume])]){
      const tr=table.insertRow();for(const v of values)tr.insertCell().textContent=v??'—';
     }
     target.replaceChildren(table);
    }
   }catch(e){if(!signal.aborted)target.textContent=e.message;}
   finally{if(!signal.aborted)btn.disabled=false;}
  };
 }
 form.querySelector('button').disabled=false;
 form.onsubmit=async e=>{
  e.preventDefault();const btn=form.querySelector('button');btn.disabled=true;output.textContent='试算中…';
  try{
   const d=await rpcQuery('profit',{...params,...Object.fromEntries(new FormData(form))},signal);
   if(!signal.aborted)output.textContent='预估盈亏 '+d.profit+' '+d.currency;
  }catch(err){if(!signal.aborted)output.textContent=err.message;}
  finally{if(!signal.aborted)btn.disabled=false;}
 };
}
