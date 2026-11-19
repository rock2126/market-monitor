import {pageLoading} from './ui-loading.js';
import {initProviderStatuses} from './provider-status.js';
import { formatPrice, asOfTick, DEFAULT_RULES, quoteState, compareQuotes, quoteMetrics } from './quote-math.js';
import {initInstrumentPicker} from './instrument-picker.js';
const $ = id => document.getElementById(id);
const palette = ['#c4a94c','#58b9ec','#9a8af2','#38c6ad','#df91bc','#f0b75b','#a2d96c','#5598f4','#b59476'];
let sources=[], ticks=[], primary='', mode='bid', socket, generation=0, paused=false, offset=0, hover=null;
const n=(v,d=2)=>Number.isFinite(v)?v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:false}):'—';
const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3});
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mid=t=>(t.bid+t.ask)/2;
let rules=DEFAULT_RULES, hidden=new Set(), view=null, bounds=null, dragging=null, selectedSources=null;
let pendingFrame=0,lastRender=0,connectedSymbol='',lastIncrement=null;
const tickRows=new Map();
function scheduleRender(){if(!pendingFrame)pendingFrame=setTimeout(()=>requestAnimationFrame(()=>{pendingFrame=0;lastRender=performance.now();render();}),Math.max(0,100-(performance.now()-lastRender)));}
function latest(){return new Map(sources.map(s=>[s.id,ticks.filter(t=>t.source===s.id).at(-1)]));}
function render(refreshHistory=true){
 const last=latest(), base=last.get(primary), now=Date.now()+offset;
 if(socket?.readyState===WebSocket.OPEN){
  const fresh=lastIncrement&&quoteState(lastIncrement,now,rules)==='live';
  $('connection').textContent=fresh?'● 实时 Tick':ticks.length?'已连接 · 当前显示快照／最近报价，等待新 Tick':'已连接 · 等待首笔 Tick';
  $('connection').className=fresh?'connection live':'connection';
 }
 $('quotes').innerHTML=sources.map(s=>{
 const t=last.get(s.id),state=quoteState(t,now,rules),deviation=compareQuotes(t,base,now,rules),metrics=quoteMetrics(t,now);
 const label={missing:selectedSources&&!selectedSources.has(s.id)?'该品种未映射':'等待报价',stale:'报价过期','clock-skew':'时钟偏差',live:''}[state];
 return `<tr class="${s.id===primary?'primary ':''}${state}"><td class="source">${escape(s.name)}<span class="status-label">${label}</span><small>${escape(s.id)}</small></td><td><span class="badge">${s.id===primary?'主源':'参考'}</span></td><td class="buy">${t?formatPrice(t.bid,t.point):'—'}</td><td class="sell">${t?formatPrice(t.ask,t.point):'—'}</td><td>${t?n((t.ask-t.bid)/t.point,1):'—'}</td><td>${t?formatPrice(mid(t),t.point):'—'}</td><td>${n(deviation.mid)}</td><td>${n(deviation.bid)}</td><td class="muted" title="源端时间到 Worker 接收时间；采集 API 耗时另保留在原始数据">${n(metrics.latency,0)}</td><td class="muted">${t?time(t.time):'—'}</td><td class="muted">${n(metrics.stagnation,1)}</td></tr>`;
 }).join('');
 if(refreshHistory){if(!paused) renderList();draw();}
}
function selectedTicks(){return ticks.filter(t=>!$('filter').value||t.source===$('filter').value).slice().sort((a,b)=>b.received-a.received||b.time-a.time);}
function renderList(){
 const rows=selectedTicks().slice(0,Number($('list-window').value)),body=$('ticks'),visible=new Set(rows);
 for(const [tick,node] of tickRows)if(!visible.has(tick)){node.remove();tickRows.delete(tick);}
 if(!rows.length){body.innerHTML='<tr><td colspan="7" class="empty-cell">暂无 tick · 等待采集端推送真实报价</td></tr>';return;}
 if(!tickRows.size)body.replaceChildren();
 let next=null;
 for(let i=rows.length-1;i>=0;i--){const t=rows[i];let row=tickRows.get(t);
  if(!row){row=document.createElement('tr');row.innerHTML=`<td class="source">${escape(sources.find(s=>s.id===t.source)?.name||t.source)}</td><td>${time(t.time)}</td><td class="muted">${time(t.received)}</td><td class="buy">${formatPrice(t.bid,t.point)}</td><td class="sell">${formatPrice(t.ask,t.point)}</td><td>${formatPrice(mid(t),t.point)}</td><td>${n((t.ask-t.bid)/t.point,1)}</td>`;tickRows.set(t,row);}
  if(row.parentNode!==body||row.nextSibling!==next)body.insertBefore(row,next);next=row;
 }
}
function draw(){
 const canvas=$('chart'),rect=canvas.getBoundingClientRect(),dpr=window.devicePixelRatio||1;
 canvas.width=rect.width*dpr;canvas.height=rect.height*dpr;const c=canvas.getContext('2d');c.scale(dpr,dpr);
 const w=rect.width,h=rect.height,p={l:12,r:170,t:20,b:28};
 const count=Number($('window').value);
 const allSeries=sources.map((s,i)=>({...s,color:palette[i%palette.length],data:ticks.filter(t=>t.source===s.id).slice(-count)})).filter(s=>s.data.length);
 $('legend').innerHTML=allSeries.map(s=>`<button data-source="${escape(s.id)}" class="${hidden.has(s.id)?'off':''}"><i class="swatch" style="background:${s.color}"></i>${escape(s.id)}</button>`).join('');
 const series=allSeries.filter(s=>!hidden.has(s.id));
 $('chart-empty').style.display=series.length?'none':'flex';$('tick-count').textContent=`${ticks.length} ticks`;
 if(!series.length){$('tooltip').style.display='none';return;}
 const all=series.flatMap(s=>s.data),value=t=>mode==='bid'?t.bid:mid(t);
 let fullMin=Math.min(...all.map(t=>t.time)),fullMax=Math.max(...all.map(t=>t.time));
 if(fullMin===fullMax){fullMin-=1000;fullMax+=1000;}
 const [xmin,xmax]=view??[fullMin,fullMax];bounds={xmin,xmax,left:p.l,right:w-p.r,fullMin,fullMax};
 const visible=all.filter(t=>t.time>=xmin&&t.time<=xmax);
 let lo=Math.min(...(visible.length?visible:all).map(value)),hi=Math.max(...(visible.length?visible:all).map(value));
 const pad=(hi-lo)*.15||hi*.0001;lo-=pad;hi+=pad;
 const point=Math.min(...all.map(t=>t.point));
 const x=t=>p.l+(t-xmin)/(xmax-xmin)*(w-p.l-p.r),y=v=>p.t+(hi-v)/(hi-lo)*(h-p.t-p.b);
 c.font='10px -apple-system,sans-serif';
 for(let i=0;i<5;i++){const v=lo+(hi-lo)*i/4,yy=y(v);c.strokeStyle='#f0f2f6';c.beginPath();c.moveTo(p.l,yy);c.lineTo(w-p.r,yy);c.stroke();c.fillStyle='#9ba4b1';c.fillText(formatPrice(v,point),w-p.r+8,yy+3);}
 for(let i=0;i<6;i++){const t=xmin+(xmax-xmin)*i/5;c.fillStyle='#9ba4b1';c.fillText(new Date(t).toLocaleTimeString('zh-CN',{hour12:false}),Math.min(w-65,Math.max(0,x(t)-20)),h-5);}
 c.save();c.beginPath();c.rect(p.l,p.t,w-p.l-p.r,h-p.t-p.b);c.clip();
 const labels=[];
 for(const s of series){c.strokeStyle=s.color;c.lineWidth=1.8;c.beginPath();s.data.forEach((t,i)=>i?c.lineTo(x(t.time),y(value(t))):c.moveTo(x(t.time),y(value(t))));c.stroke();const t=asOfTick(s.data,xmax);if(t&&t.time>=xmin){c.fillStyle=s.color;c.beginPath();c.arc(x(t.time),y(value(t)),2.5,0,Math.PI*2);c.fill();labels.push({s,t,original:y(value(t)),yy:y(value(t))});}}
 c.restore();
 labels.sort((a,b)=>a.yy-b.yy);const gap=Math.min(19,(h-p.t-p.b)/Math.max(1,labels.length));
 for(let i=0;i<labels.length;i++)labels[i].yy=Math.max(p.t+8,labels[i].yy,i?labels[i-1].yy+gap:p.t+8);
 for(let i=labels.length-1;i>=0;i--)labels[i].yy=Math.min(h-p.b-8,labels[i].yy,i<labels.length-1?labels[i+1].yy-gap:h-p.b-8);
 for(const {s,t,original,yy} of labels){c.strokeStyle=s.color;c.beginPath();c.moveTo(w-p.r,original);c.lineTo(w-p.r+8,yy);c.stroke();c.fillStyle=s.color;c.fillRect(w-p.r+8,yy-8,p.r-10,16);c.fillStyle='#213143';c.font='10px ui-monospace,monospace';c.fillText(`${s.id} ${formatPrice(value(t),t.point)}`,w-p.r+12,yy+3,p.r-18);}
 if(hover!==null&&hover>=p.l&&hover<=w-p.r){const at=xmin+(hover-p.l)/(w-p.l-p.r)*(xmax-xmin);c.strokeStyle='#bdc5d1';c.setLineDash([3,3]);c.beginPath();c.moveTo(hover,p.t);c.lineTo(hover,h-p.b);c.stroke();c.setLineDash([]);const tooltip=$('tooltip');tooltip.innerHTML=`<b>${time(at)}</b>`+series.map(s=>{const tick=asOfTick(s.data,at);return `<div style="color:${s.color}">${escape(s.id)} &nbsp; ${tick?formatPrice(value(tick),tick.point):'—'}${tick?` <small>(${time(tick.time)})</small>`:''}</div>`}).join('');tooltip.style.display='block';tooltip.style.left=`${Math.max(0,Math.min(w-270,hover+16))}px`;}else $('tooltip').style.display='none';
}
function connect(selection,useEvents=false){
 if(selection){
  const available=selection.instrument?(selection.comparison?selection.instrument.members.map(m=>m.source):[selection.instrument.source]):null;
  selectedSources=available?new Set(available):null;
  for(const option of $('primary').options)option.disabled=Boolean(selectedSources&&!selectedSources.has(option.value));
  if(available&&!available.includes(primary)){primary=available[0];$('primary').value=primary;}
  // A source filter from the previous instrument must not hide the new instrument's ticks.
  $('filter').value='';paused=false;$('pause').textContent='暂停列表';hidden.clear();
 }
 const token=++generation;if(socket)socket.close();
 if(connectedSymbol!==$('symbol').value){ticks=[];view=null;hover=null;connectedSymbol=$('symbol').value;}
 lastIncrement=null;offset=0;render();$('connection').textContent='连接中';$('connection').className='connection';
 const url=new URL(useEvents?'/api/events':'/api/stream',location.href);
 if(!useEvents)url.protocol=location.protocol==='https:'?'wss:':'ws:';
 url.searchParams.set('symbol',connectedSymbol);
 const channel=useEvents?new EventSource(url):new WebSocket(url);
 socket=channel;
 // A proxy may stall the WebSocket upgrade or the first frame.
 const handshake=setTimeout(()=>{if(token===generation&&!useEvents)connect(undefined,true);},8000);
 socket.onopen=()=>{if(token===generation)render(false);};
 socket.onmessage=e=>{if(token!==generation)return;clearTimeout(handshake);try{const data=JSON.parse(e.data);if(data.type==='snapshot')ticks=data.ticks;else{for(const tick of data.ticks)if(quoteState(tick,data.serverTime,rules)==='live')lastIncrement=tick; ticks.push(...data.ticks);ticks=sources.flatMap(s=>ticks.filter(t=>t.source===s.id).slice(-500)).sort((a,b)=>a.received-b.received);}if(data.resetSource){view=null;hover=null;renderList();}offset=data.serverTime-Date.now();scheduleRender();}catch{showError('行情数据解析失败');}};
 const reconnect=()=>{
  clearTimeout(handshake);
  if(token!==generation)return;
  $('connection').textContent='连接断开 · 重连中';$('connection').className='connection';
  setTimeout(()=>{if(token===generation)connect(undefined,!useEvents);},2000);
 };
 if(useEvents)channel.onerror=()=>{channel.close();reconnect();};
 else{channel.onclose=reconnect;channel.onerror=()=>channel.close();}

}
// Background tabs can outlive the upstream watch lease even while their socket stays open.
function resumeStream(){
 if(!connectedSymbol||document.hidden)return;
 if(socket?.readyState!==WebSocket.CONNECTING)connect();
}
window.addEventListener('online',resumeStream);
document.addEventListener('visibilitychange',resumeStream);
function showError(message){$('error').hidden=false;$('error').textContent=message;}
$('symbol').onchange=()=>{localStorage.setItem('symbol',$('symbol').value);connect();};$('primary').onchange=()=>{primary=$('primary').value;render();};
for(const m of ['bid','mid'])$(m).onclick=()=>{mode=m;$('bid').classList.toggle('active',m==='bid');$('mid').classList.toggle('active',m==='mid');draw();};
$('filter').onchange=$('list-window').onchange=()=>{if(!paused)renderList();};$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?'继续列表':'暂停列表';if(!paused)renderList();};
$('export').onclick=()=>{const rows=[['source','symbol','time_utc','received_utc','bid','ask','mid','spread_points'],...selectedTicks().map(t=>[t.source,t.symbol,new Date(t.time).toISOString(),new Date(t.received).toISOString(),t.bid,t.ask,mid(t),(t.ask-t.bid)/t.point])];const csv=rows.map(row=>row.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\r\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download=`ticks-${$('symbol').value}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
$('window').onchange=()=>{view=null;draw();};$('reset-chart').onclick=()=>{view=null;draw();};
$('legend').onclick=e=>{const b=e.target.closest('button[data-source]');if(!b)return;hidden.has(b.dataset.source)?hidden.delete(b.dataset.source):hidden.add(b.dataset.source);draw();};
$('chart').onwheel=e=>{if(!bounds)return;e.preventDefault();const span=bounds.xmax-bounds.xmin,ratio=Math.max(0,Math.min(1,(e.offsetX-bounds.left)/(bounds.right-bounds.left))),factor=e.deltaY>0?1.25:.8,newSpan=Math.max(100,Math.min((bounds.fullMax-bounds.fullMin)*2,span*factor)),anchor=bounds.xmin+span*ratio;view=[anchor-newSpan*ratio,anchor+newSpan*(1-ratio)];draw();};
$('chart').onpointerdown=e=>{if(!bounds)return;dragging={x:e.offsetX,range:[bounds.xmin,bounds.xmax],width:bounds.right-bounds.left};$('chart').setPointerCapture(e.pointerId);};
$('chart').onpointerup=()=>{dragging=null;};$('chart').onpointercancel=()=>{dragging=null;};$('chart').ondblclick=()=>{view=null;draw();};
$('chart').onmousemove=e=>{if(dragging){const shift=(e.offsetX-dragging.x)/dragging.width*(dragging.range[1]-dragging.range[0]);view=dragging.range.map(t=>t-shift);}hover=e.offsetX;draw();};$('chart').onmouseleave=()=>{hover=null;$('tooltip').style.display='none';draw();};new ResizeObserver(draw).observe($('chart'));
try{const r=await fetch('/api/config');if(!r.ok)throw new Error('无法读取来源配置');const config=await r.json();sources=config.sources;initProviderStatuses(sources);rules={...DEFAULT_RULES,...config.rules};$('rules').textContent='偏离 = (参考价 / 主源价 − 1) × 10000 bps，正值表示参考源更高。延迟 = Worker 接收时间 − 源端报价时间，负值显示 — 并提示时钟偏差。停价 = 当前时间 − Bid 或 Ask 最后一次变化时间。超过 '+rules.staleAfterMs/1000+' 秒视为过期，过期源不参与偏离计算。换算必须显式配置币种与倍率；原始报价保留用于核对。';primary=config.defaults?.primary||sources[0].id;$('primary').innerHTML=sources.map(s=>`<option value="${escape(s.id)}">${escape(s.name)}</option>`).join('');$('primary').value=primary;initInstrumentPicker(config,connect);$('filter').innerHTML+=sources.map(s=>`<option value="${escape(s.id)}">${escape(s.name)}</option>`).join('');for(const id of ['symbol','symbol-category','primary'])$(id).disabled=false;pageLoading('');setInterval(()=>render(false),1000);}catch(e){pageLoading('');showError(e.message);}
