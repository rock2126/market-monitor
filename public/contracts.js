import {contractTools} from './metarpc-tools.js';
import {pageLoading} from './ui-loading.js';
import {initProviderStatuses} from './provider-status.js';
import {formatAttribute,specificationTables} from './contract-spec.js';
const $=id=>document.getElementById(id),esc=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fields=[['source','来源'],['symbol','品种代码'],['name','名称'],['category','类别'],['contractSize','合约大小'],['currencyBase','基础货币'],['currencyProfit','盈利货币'],['currencyMargin','保证金货币'],['digits','报价小数位'],['volumeRange','单笔手数'],['volumeStep','手数差值'],['stopsLevel','挂单距离'],['swapLong','隔夜利息多'],['swapShort','隔夜利息空'],['calculationMode','计算模式'],['swapCalculationType','库存费类型'],['swapRates','按星期库存费率（倍率）'],['quoteSessions','报价时段'],['tradeSessions','交易时段'],['swapRollover3Days','三倍库存费日'],['initialMargin','初始保证金（固定金额／手）'],['maintenanceMargin','维持保证金（固定金额／手）']];
let sources=[],rows=[],page=0,total=0,version=0,token='',timer,lastRows='',loadController,loading=false;
$('head').innerHTML=['来源','品种 / 名称','类别','合约大小','单笔手数','详情'].map(label=>`<th scope="col">${label}</th>`).join('');
const val=(r,k)=>k==='volumeRange'?(r.volumeMin==null||r.volumeMax==null?null:`${r.volumeMin}～${r.volumeMax}`):formatAttribute(r,k);
function renderRows(){
 $('contracts').innerHTML=rows.length?rows.map((r,i)=>`<tr data-index="${i}"><td><span class="contract-source" title="${esc(r.source)}">${esc(sources.find(s=>s.id===r.source)?.name??r.source)}</span></td><td><button class="contract-symbol" aria-label="查看 ${esc(r.symbol)} 的完整合约属性" title="${esc(r.symbol)}">${esc(r.symbol)}</button><span class="contract-name" title="${esc(r.name)}">${esc(r.name)}</span></td><td><span class="contract-category" title="${esc(r.category)}">${esc(r.category)}</span></td><td>${esc(val(r,'contractSize'))}</td><td>${esc(val(r,'volumeRange'))}</td><td><button class="contract-detail" aria-label="查看 ${esc(r.source)} ${esc(r.symbol)} 的完整属性">查看</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty-cell">暂无合约属性 · 请同步品种目录</td></tr>';
}

function query(limit=100,offset=page*100){return new URLSearchParams({source:$('source').value,q:$('search').value,limit,offset});}
async function json(url,options){const r=await fetch(url,options),data=await r.json();if(!r.ok)throw new Error(data.error||`HTTP ${r.status}`);return data;}
function error(e){$('error').hidden=false;$('error').textContent=e.message;}
async function load(feedback=true){
 if(!feedback&&loading)return;
 const current=++version;loadController?.abort();loadController=new AbortController();loading=true;
 if(feedback)pageLoading('正在读取合约属性…');
 $('contracts').setAttribute('aria-busy','true');
 try{
  const data=await json('/api/contracts?'+query(),{signal:loadController.signal});if(current!==version)return;
  rows=data.rows;total=data.total;const signature=JSON.stringify(rows),unchanged=signature===lastRows;lastRows=signature;
  $('total').textContent=`共 ${total} 条`;
  if(!unchanged)renderRows();
  $('page').textContent=`${page+1} / ${Math.max(1,Math.ceil(total/100))}`;$('prev').disabled=page===0;$('next').disabled=(page+1)*100>=total;
  $('status').textContent=`最近读取 ${new Date().toLocaleTimeString('zh-CN')}`;$('error').hidden=true;
 }catch(e){if(current===version&&e.name!=='AbortError')error(e);}
 finally{if(current===version){loading=false;pageLoading('');$('contracts').setAttribute('aria-busy','false');}}
}
let detailController;
$('detail').addEventListener('close',()=>detailController?.abort());
$('contracts').onclick=async e=>{
 const tr=e.target.closest('tr[data-index]');if(!tr)return;const r=rows[Number(tr.dataset.index)];
 $('detail-title').textContent=`${r.source} / ${r.symbol}`;
 const detailFields=[...fields.filter(([k])=>!['swapRates','quoteSessions','tradeSessions'].includes(k)),['executionMode','执行模式'],['fillingModes','成交填充模式'],['pipSize','标准点大小（pip）'],['updatedAt','最近同步时间']];
 $('detail-fields').innerHTML=detailFields.map(([k,label])=>`<dt>${label}</dt><dd>${esc(k==='updatedAt'?new Date(r[k]).toLocaleString('zh-CN'):val(r,k))}</dd>`).join('');
 detailController?.abort();
 const controller=new AbortController();detailController=controller;
 const remote=sources.some(s=>s.id===r.source&&s.provider==='metarpc');
 const section=$('margin-estimate'),refresh=$('refresh-margin'),result=$('margin-result');
 section.hidden=!remote;contractTools(r,remote,controller.signal);
 if(remote){
  const loadMargin=async()=>{
   refresh.disabled=true;
   result.textContent='正在按券商最近报价试算…';
   try{
    const estimate=await json('/api/contracts/margin?'+new URLSearchParams({source:r.source,symbol:r.symbol}),{signal:controller.signal});
    if(controller.signal.aborted)return;
    const time=value=>new Date(value).toLocaleString('zh-CN',{hour12:false});
    const age=estimate.quoteTime?Date.parse(estimate.calculatedAt)-Date.parse(estimate.quoteTime):NaN;
    const timing=age>10000?'（报价距试算超过 10 秒）':age< -2000?'（源端时钟超前）':'';
    const lines=[['买入','Ask',estimate.buy],['卖出','Bid',estimate.sell]].map(([label,side,entry])=>
     '<tr><td>'+label+' 1 手</td><td>'+side+' '+esc(entry.price)+'</td><td>'+esc(entry.amount==null?entry.error:entry.amount+' '+estimate.currency)+'</td></tr>');
    result.innerHTML='<table><thead><tr><th>方向与手数</th><th>开仓参考价</th><th>预估保证金</th></tr></thead><tbody>'+lines.join('')+'</tbody></table>'+
     '<p>报价时间 '+esc(estimate.quoteTime?time(estimate.quoteTime):'未提供')+timing+' · 试算时间 '+esc(time(estimate.calculatedAt))+'</p>'+
     '<p>MT5 按该账户和合约规则独立估算一笔新开仓，结果以账户币种计。已有持仓和挂单不计入。</p>';
   }catch(e){if(!controller.signal.aborted)result.textContent=e.message;}
   finally{if(!controller.signal.aborted)refresh.disabled=false;}
  };
  refresh.onclick=loadMargin;
  void loadMargin();
 }
 const tables=$('specification-tables');
 tables.innerHTML=specificationTables(r);
 $('raw').textContent=JSON.stringify(r.raw??r,null,2);$('detail').showModal();
 if(!remote)return;
 tables.setAttribute('aria-busy','true');
 tables.innerHTML='<p role="status">正在读取券商时段和保证金比例…</p>';
 try{
  const extra=await json('/api/contracts/detail?'+new URLSearchParams({source:r.source,symbol:r.symbol}),{signal:controller.signal});
  if(controller.signal.aborted)return;
  const warning=extra.warnings?.length?'暂未读到：'+extra.warnings.join('、'):'';
  tables.innerHTML=(warning?'<p role="status">'+esc(warning)+'</p>':'')+specificationTables({...r,...extra});
 }catch(e){
  if(!controller.signal.aborted)tables.innerHTML='<p role="alert">'+esc(e.message)+'</p>'+specificationTables(r);
 }finally{if(detailController===controller)tables.removeAttribute('aria-busy');}
};$('close').onclick=()=>$('detail').close();
$('source').onchange=()=>{page=0;load();};$('search').oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>{page=0;load();},250);};$('prev').onclick=()=>{page--;load();};$('next').onclick=()=>{page++;load();};
$('export').onclick=async()=>{try{const result=await json('/api/contracts?'+query(20000,0));if(result.total>20000)throw new Error('导出上限 20000 条，请缩小筛选范围');const data=[fields.map(([,label])=>label),...result.rows.map(r=>fields.map(([k])=>val(r,k)??''))];const csv=data.map(row=>row.map(v=>'"'+String(v).replace(/^[=+@\t\r]/,"'$&").replace(/"/g,'""')+'"').join(',')).join('\r\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download='contracts.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}catch(e){error(e);}};
async function sync(all){try{if(!token){token=prompt('输入采集管理令牌（仅保存在当前页面内存中）');if(!token)return;}const ids=sources.filter(s=>s.contractSync&&(!$('source').value||s.id===$('source').value)).map(s=>s.id);if(!ids.length)throw new Error('当前来源不支持合约同步');let symbols=[];if(!all){const result=await json('/api/contracts?'+query(20000,0));if(!result.total)throw new Error('当前筛选无品种，请使用同步全部');if(result.total>20000)throw new Error('请缩小筛选范围');symbols=[...new Set(result.rows.map(r=>r.symbol))];}const data=await json('/api/contracts/sync',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({sources:ids,symbols})});$('status').textContent=`已提交 ${data.queued} 个来源的同步任务，等待采集端执行`;await loadJobs();}catch(e){if(e.message.includes('令牌'))token='';error(e);}}
async function loadJobs(){
 if(!token)return;
 try{const data=await json('/api/contracts/status',{headers:{Authorization:`Bearer ${token}`}});
 const labels={queued:'排队中',running:'执行中',completed:'已完成',failed:'失败'};
 $('sync-summary').textContent=`${data.jobs.length} 个来源`;
 $('sync-jobs').innerHTML=data.jobs.map(j=>`<div class="sync-job"><b>${esc(sources.find(s=>s.id===j.source)?.name||j.source)}</b><span class="${esc(j.status)}">${j.offline?'采集端离线 / 等待接管':labels[j.status]||esc(j.status)}</span><progress max="${j.total||1}" value="${j.completed||0}"></progress><span>${j.completed??0} / ${j.total??'—'}</span><span>${esc(j.error||'')}</span><span>${new Date(j.updatedAt).toLocaleString('zh-CN')}</span></div>`).join('')||'暂无同步任务';
 }catch(e){error(e);}
}
setInterval(loadJobs,3000);
$('sync-all').onclick=()=>sync(true);$('sync-filter').onclick=()=>sync(false);
try{
 await Promise.all([
  json('/api/config?view=summary').then(config=>{sources=config.sources;initProviderStatuses(sources);$('source').innerHTML+=sources.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');renderRows();}),
  load()
 ]);
 setInterval(()=>load(false),15000);
}catch(e){pageLoading('');error(e);}
