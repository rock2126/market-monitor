import {diagnosticText} from './metarpc-tools.js';
import {pageLoading} from './ui-loading.js';
const $=id=>document.getElementById(id),esc=value=>String(value??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const views={billing:['费用账单','MetaApi 服务余额、计费状态与账单明细'],alerts:['报警中心','Lark 行情异常与恢复通知'],history:['历史行情','按原生品种查询券商历史 K 线与 Tick']};
let publicRead=false;
let view='accounts',sources=[],version=0,controller,symbolVersion=0,symbolController,symbolTimer,exportRows=[],nextAction=null,billOffset=0;
const labels={balance:'余额',equity:'净值',margin:'已用保证金',freeMargin:'可用保证金',marginLevel:'保证金水平 %',credit:'信用额',leverage:'杠杆',profit:'累计利润',deposits:'累计入金',withdrawals:'累计出金',trades:'已平仓交易数',wonTradesPercent:'胜率 %',maxDrawdown:'最大回撤 %',profitFactor:'盈利因子',sharpeRatio:'夏普比率',sortinoRatio:'索提诺比率',gain:'时间加权收益率 %',dailyGain:'日复合收益率 %',monthlyGain:'月复合收益率 %',lots:'累计手数',pips:'累计点数',commissions:'累计佣金',interest:'累计库存费',averageWin:'平均盈利',averageLoss:'平均亏损',expectancy:'每笔期望利润',longTrades:'多头交易数',shortTrades:'空头交易数',amount:'账户余额',trialAmount:'试用余额',advanceAmount:'已用预支',availableAdvanceAmount:'可用预支',bonusBalanceAmount:'奖励余额',frozenBonusBalanceAmount:'冻结奖励',totalAvailableAmount:'总可用余额',cost:'费用',subtotal:'服务小计',paidFromBalance:'余额抵扣',amountRefunded:'退款金额',taxPercent:'税率 %',type:'类型',startDate:'计费开始',endDate:'计费结束',dueDate:'到期日',status:'状态',teamName:'团队',invoiceId:'发票编号',_id:'记录编号',symbol:'品种',time:'UTC 时间',brokerTime:'券商时间',bid:'Bid',ask:'Ask',last:'Last',volume:'手数／量',side:'方向',open:'开盘',high:'最高',low:'最低',close:'收盘',tickVolume:'Tick 量',spread:'点差(P)',state:'K 线状态',timeframe:'周期',openTime:'开仓（券商时间）',closeTime:'平仓（券商时间）',openPrice:'开仓价',closePrice:'平仓价',positionId:'持仓编号',durationInMinutes:'持仓分钟',success:'盈亏状态',rate:'单价',unit:'单位',description:'项目',accessTerminated:'服务已停用',amountPastDue:'逾期金额',accessDeadline:'服务期限',planId:'套餐',thresholdCost:'扣费阈值',lastBilledAt:'最近结算'};
const statusLabels={preparing:'准备中',pending:'待结算',successful:'已结算',payment_failed:'付款失败',processing:'处理中',refunded:'已退款',DEPLOYED:'已部署',UNDEPLOYED:'未部署',CONNECTED:'已连接',DISCONNECTED:'未连接',true:'是',false:'否'};
function value(v){if(v===null||v===undefined||v==='')return '—';if(typeof v==='boolean')return v?'是':'否';return statusLabels[String(v)]??String(v);}
const metric=(key,v,unit='')=>`<div class="card metric"><small>${esc(labels[key]??key)}</small><b>${esc(value(v))}</b>${unit?`<span>${esc(unit)}</span>`:''}</div>`;
const table=(rows,fields,action,cell=(r,k)=>esc(value(r[k])))=>rows.length?`<div class="table-wrap"><table><thead><tr>${fields.map(k=>`<th>${esc(labels[k]??k)}</th>`).join('')}${action?'<th>详情</th>':''}</tr></thead><tbody>${rows.map(r=>`<tr>${fields.map(k=>`<td>${cell(r,k)}</td>`).join('')}${action?`<td><button class="portal-table-action" data-bill="${esc(r._id)}">查看明细</button></td>`:''}</tr>`).join('')}</tbody></table></div>`:'<div class="portal-empty">本次查询没有记录</div>';
const section=(title,body)=>`<section class="card portal-section"><h2>${esc(title)}</h2>${body}</section>`;
function error(message){$('error').hidden=false;$('error').textContent=message;}
async function api(path,options={}){const r=await fetch('/api/portal'+path,{cache:'no-store',credentials:'same-origin',...options});let d;try{d=await r.json();}catch{throw Error('数据响应无效，请重试');}if(r.status===401){locked();throw Error('请重新登录工作台');}if(!r.ok||r.status===202)throw Error(d.message||d.error||'读取失败');return d;}
function locked(){$('workspace').hidden=true;$('login-panel').hidden=false;$('logout').hidden=true;$('result').replaceChildren();$('bill-dialog').close();$('bill-detail').replaceChildren();exportRows=[];}
function reset(){controller?.abort();version++;symbolController?.abort();symbolVersion++;document.querySelectorAll('#workspace button').forEach(b=>b.disabled=false);$('result').replaceChildren();$('notice').hidden=true;$('error').hidden=true;$('checked').textContent='';$('data-actions').hidden=true;exportRows=[];nextAction=null;}
function dataActions(rows,next){exportRows=rows;$('data-actions').hidden=false;$('data-export').disabled=!rows.length;$('next-page').hidden=!next;nextAction=next;}
function chart(rows,key,title,candles=false){
 const valid=rows.filter(r=>Number.isFinite(r[key]));if(!valid.length)return '';
 const data=valid.slice().sort((a,b)=>String(a.time??a.date).localeCompare(String(b.time??b.date))),w=1000,h=240,p=40;
 let lo=Math.min(...data.map(r=>candles?r.low:r[key])),hi=Math.max(...data.map(r=>candles?r.high:r[key]));const padding=(hi-lo)*.1||Math.abs(hi)*.001||1;lo-=padding;hi+=padding;
 const x=i=>p+i/Math.max(1,data.length-1)*(w-p*2),y=v=>h-p-(v-lo)/(hi-lo)*(h-p*2);
 let shapes='';for(let i=0;i<4;i++){const v=lo+(hi-lo)*i/3;shapes+=`<line x1="${p}" y1="${y(v)}" x2="${w-p}" y2="${y(v)}" stroke="#e9edf2"/><text x="${p}" y="${y(v)-5}">${esc(Number(v.toPrecision(7)))}</text>`;}
 if(candles){const width=Math.min(8,(w-p*2)/data.length*.65);shapes+=data.map((r,i)=>{const c=r.close>=r.open?'#24a581':'#e36e7d';return `<g><title>${esc(r.time)} O:${esc(r.open)} H:${esc(r.high)} L:${esc(r.low)} C:${esc(r.close)}</title><line x1="${x(i)}" x2="${x(i)}" y1="${y(r.high)}" y2="${y(r.low)}" stroke="${c}"/><rect x="${x(i)-width/2}" y="${Math.min(y(r.open),y(r.close))}" width="${width}" height="${Math.max(1,Math.abs(y(r.open)-y(r.close)))}" fill="${c}"/></g>`;}).join('');}
 else shapes+=`<polyline fill="none" stroke="#b89b36" stroke-width="2" points="${data.map((r,i)=>x(i)+','+y(r[key])).join(' ')}"/>`;
 const first=String(data[0].time??data[0].date),last=String(data.at(-1).time??data.at(-1).date);return `<svg class="portal-chart" role="img" aria-label="${esc(title)}" viewBox="0 0 ${w} ${h}"><title>${esc(title)}</title>${shapes}<text x="${p}" y="${h-8}">${esc(first)}</text><text x="${w-p}" y="${h-8}" text-anchor="end">${esc(last)}</text></svg>`;
}
async function run(message,read,render){
 const current=++version;controller?.abort();controller=new AbortController();pageLoading(message);$('error').hidden=true;$('notice').hidden=true;
 document.querySelectorAll('#workspace button').forEach(b=>b.disabled=true);
 try{const d=await read(controller.signal);if(current!==version)return;render(d);$('checked').textContent='读取于 '+new Date(d.checkedAt??Date.now()).toLocaleString('zh-CN');}
 catch(e){if(current===version&&e.name!=='AbortError')error(e.message);}
 finally{if(current===version){pageLoading('');document.querySelectorAll('#workspace button').forEach(b=>b.disabled=false);$('data-export').disabled=!exportRows.length;}}
}
async function accounts(){return run('正在读取真实账户信息…',signal=>api('/accounts',{signal}),d=>{
 $('result').innerHTML=d.accounts.map(a=>{if(!a.ok)return section(a.name,`<p class="error-copy">${esc(a.message)}</p>`);const i=a.data.information,h=a.data.hosting;
 return section(a.name,`<div class="account-title"><span>${esc(i.login)} · ${esc(i.server)} · ${esc(i.broker)}</span><span class="portal-state">${esc(value(h.connectionStatus))} / ${esc(value(h.state))}</span></div><div class="portal-grid">${['balance','equity','margin','freeMargin'].map(k=>metric(k,i[k],i.currency)).join('')}</div><div class="account-meta">${[['账户类型',i.type],['杠杆',i.leverage],['信用额',i.credit],['保证金水平 %',i.marginLevel],['投资者只读',i.investorMode],['允许交易',i.tradeAllowed],['区域',h.region],['资源槽',h.resourceSlots],['上游推送间隔（秒）',h.quoteStreamingIntervalInSeconds],['MetaStats 已启用',h.metastatsApiEnabled]].map(([k,v])=>`<span>${esc(k)}：<b>${esc(value(v))}</b></span>`).join('')}</div>`);
 }).join('');dataActions(d.accounts.filter(a=>a.ok).map(a=>({source:a.source,...a.data.information,...a.data.hosting})),null);
 });}
async function stats(){const source=$('portal-source').value,includeOpen=$('stats-open').value;reset();return run('正在计算交易统计，首次可能需要较长时间…',signal=>api('/metrics?'+new URLSearchParams({source,includeOpen}),{signal}),d=>{
 const m=d.metrics;$('result').innerHTML=`<div class="portal-grid">${['balance','equity','profit','trades','wonTradesPercent','maxDrawdown','profitFactor','gain'].map(k=>metric(k,m[k],['balance','equity','profit'].includes(k)?d.currency:'')).join('')}</div>`+section('每日余额 · 券商日期',chart(m.dailyGrowth??[],'balance','每日余额'))+section('统计详情',`<div class="detail-grid">${Object.entries(m).filter(([,v])=>v===null||typeof v!=='object').map(([k,v])=>`<p>${esc(labels[k]??k)}：<b>${esc(value(v))}</b></p>`).join('')}</div>`)+section('每日表现',table(m.dailyGrowth??[],['date','balance','profit','totalProfit','gains','drawdownPercentage']));
 for(const [key,title]of [['currencySummary','品种统计'],['monthlyAnalytics','月度分析'],['riskOfRuin','破产风险估计'],['closeTradesByWeekDay','按平仓星期'],['openTradesByHour','按开仓小时']])if(Array.isArray(m[key])&&m[key].length)$('result').innerHTML+=section(title,table(m[key].map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,typeof v==='object'?JSON.stringify(v):v]))),Object.keys(m[key][0])));
 if(m.periods)$('result').innerHTML+=section('分期统计',table(Object.entries(m.periods).map(([period,row])=>({period,...row})),['period','profit','trades','gain','wonTradesPercent']));
 dataActions([Object.fromEntries(Object.entries(m).filter(([,v])=>v===null||typeof v!=='object'))],null);
 });}
function brokerTime(id){const raw=$(id).value;if(!raw)return '';return raw.replace('T',' ').padEnd(19,':00')+'.000';}
async function trades(offset=0,open=false){const source=$('portal-source').value,start=brokerTime('trade-start'),end=brokerTime('trade-end');if(!open&&(!start||!end)){error('请填写券商时间范围');return;}reset();return run('正在读取交易记录…',signal=>api(open?'/open-trades?'+new URLSearchParams({source}):'/trades?'+new URLSearchParams({source,start,end,offset:String(offset),limit:'100'}),{signal}),d=>{
 const fields=['symbol','type','volume','profit','openTime','closeTime','openPrice','closePrice','positionId'];$('result').innerHTML=section(open?'当前持仓 · 券商时间':'历史交易 · 券商时间 · 本页记录',table(d.rows,fields));dataActions(d.rows,d.hasMore?()=>trades(offset+100):null);
 });}
async function symbols(){
 const rpc=sources.find(s=>s.id===$('portal-source').value)?.provider==='metarpc';
 const option=$('history-kind').querySelector('option[value="ticks"]');
 if(option){option.disabled=rpc;option.textContent=rpc?'历史 Tick（MetaRPC 暂不提供）':'历史 Tick';if(rpc&&$('history-kind').value==='ticks'){$('history-kind').value='candles';$('history-kind').onchange();}}

 const current=++symbolVersion;symbolController?.abort();symbolController=new AbortController();const previous=$('history-symbol').value;$('history-symbol').disabled=true;
 try{const d=await api('/symbols?'+new URLSearchParams({source:$('portal-source').value,q:$('history-search').value}),{signal:symbolController.signal});if(current!==symbolVersion)return;
 $('history-symbol').innerHTML=d.rows.map(r=>`<option value="${esc(r.symbol)}">${esc(r.symbol)} · ${esc(r.name)}</option>`).join('');const preferred=d.rows.find(r=>r.symbol===previous)??d.rows.find(r=>/^XAUUSD/.test(r.symbol));if(preferred)$('history-symbol').value=preferred.symbol;
 $('query-note').textContent=d.total>200?`共 ${d.total} 个品种，列出前 200 项，可搜索全部`:`共 ${d.total} 个原生品种`;
 }catch(e){if(current===symbolVersion&&e.name!=='AbortError')error(e.message);}finally{if(current===symbolVersion)$('history-symbol').disabled=false;}
}
async function history(cursor){
 const source=$('portal-source').value,symbol=$('history-symbol').value,kind=$('history-kind').value,timeframe=$('history-timeframe').value,limit=$('history-limit').value,local=$('history-time').value;
 if(!symbol){error('请选择该来源的原生品种');return;}const startTime=cursor?.startTime??(local?new Date(local).toISOString():''),offset=cursor?.offset??0;reset();return run('正在下载历史行情，首次查询可能需要较长时间…',signal=>api('/history?'+new URLSearchParams({source,symbol,kind,timeframe,limit,startTime,offset:String(offset)}),{signal}),d=>{
 const fields=kind==='ticks'?['time','brokerTime','bid','ask','last','volume','side']:['time','brokerTime','open','high','low','close','tickVolume','spread','state'];
 const rows=d.rows.slice().sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));$('result').innerHTML=section(`${symbol} · ${kind==='ticks'?'Tick / Bid':'K 线 '+timeframe} · ${d.rows.length} 条`,chart(rows,kind==='ticks'?'bid':'close',symbol+' 历史行情',kind==='candles')+table(rows,fields));
 $('notice').hidden=false;$('notice').textContent=kind==='ticks'?'Tick 从起始时间向后读取。空结果表示上游本次未返回记录，可更换起始时间重试。':'K 线从截止时间向前读取，表格按 UTC 时间升序排列；最新 K 线可能尚未收盘。';dataActions(d.rows,d.next?()=>history(d.next):null);
 });}
function billingError(result,empty){return result.ok?null:result.upstreamStatus===404?`<p>${esc(empty)}</p>`:`<p class="error-copy">${esc(result.message)}</p>`;}
async function billing(offset=0){billOffset=offset;reset();return run('正在读取 MetaApi 余额与费用账单…',signal=>api('/billing?'+new URLSearchParams({offset:String(offset),limit:'20'}),{signal}),d=>{
 $('result').innerHTML=section('MetaApi 服务余额 · USD',billingError(d.balance,'暂无余额数据')??`<div class="portal-grid">${Object.entries(d.balance.data).map(([k,v])=>metric(k,v,'USD')).join('')}</div>`)+section('计费状态',billingError(d.statuses,'暂无计费状态')??table(d.statuses.data,['teamName','planId','amountPastDue','accessTerminated','accessDeadline','thresholdCost']))+section('当前待结账单 · USD',billingError(d.pending,'当前没有待结账单')??billContent(d.pending.data))+section('已生成账单 · USD',billingError(d.bills,'暂无账单')??`<p>共 ${esc(d.bills.data?.count)} 条 · 本页 ${offset+1}–${offset+(d.bills.data?.rows.length??0)}</p>`+table(d.bills.data?.rows??[],['_id','startDate','endDate','cost','status'],true));
 dataActions(d.bills.ok?d.bills.data.rows:[],d.bills.ok&&offset+d.bills.data.rows.length<d.bills.data.count?()=>billing(offset+20):null);
 });}
async function alerts(){return run('正在读取报警状态…',signal=>api('/alerts',{signal}),d=>{
 const fields=['at','name','kind','condition','delivery'];
 const eventCell=(r,k)=>k==='condition'?esc(r.condition)+'<details><summary>判定记录</summary><small>'+esc(r.eventId)+'</small>'+(r.replay?'<p><button data-replay="'+esc(r.eventId)+'">查看 Tick 回放与诊断</button></p><div data-replay-result></div>':'')+r.quoteEvidence.split('\n').filter(Boolean).map(line=>'<p>'+esc(line)+'</p>').join('')+'</details>':esc(value(r[k]));
 const rows=d.events.map(e=>({at:new Date(e.at).toLocaleString('zh-CN'),name:e.name,kind:{alert:'异常',recovery:'恢复',test:'通道测试'}[e.kind]??e.kind,condition:e.condition,eventId:e.episodeId??e.id,replay:!!e.episodeId,quoteEvidence:[...(e.items??[]),...(e.evidenceLines??[])].join('\n')||(e.key.includes(':deviation:')?'该历史记录未保存报价快照':''),delivery:e.detailOnly?'已并入该品种事件':e.deliveredAt?'已送达':e.error||'等待发送'}));
 $('result').innerHTML=`<div class="portal-grid">${metric('通知通道',d.configured?'Lark 已配置':'待配置')}${metric('监控状态',d.enabled?'已启用':'已停用')}${metric('持续异常',d.incidents.length)}${metric('待发送',d.pending)}</div>`+section('后台常驻订阅',d.backgroundWatch?'<details><summary>'+esc(d.backgroundWatch.symbols?.length??0)+' 个常驻品种 · 查看各来源订阅</summary>'+table((d.backgroundWatch.symbols??[]).map(s=>({symbol:s.symbol,'来源':s.members?.map(m=>m.source+' '+({subscribed:'已续订',error:'续订异常',live:'已订阅'}[m.phase]??m.phase)).join('、')??s.error})),['symbol','来源'])+'</details><p>'+esc(d.backgroundWatch.error||'最近续订 '+new Date(d.backgroundWatch.updatedAt).toLocaleString('zh-CN'))+'</p>':'<p>等待后台首次续订</p>')+section('检测规则',`<p>每 5 秒检测 Lex App ws 当前活跃订阅。与同品种参考源的中间价绝对偏离严格超过 10 BPS（0.1%），或 Bid/Ask 连续不变超过 10 秒时开始观察。</p><p>偏离以对应参考源的中间价为基准。两笔有效报价的源端时间差最多 ${esc(d.rules.maxQuoteSkewMs)} 毫秒，超过时暂停偏离和恢复判定。</p><p>停价按监控端收到的 Lex 买卖价计时。超过 10 秒未观察到变价，且至少一个同品种参考源报价有效、最近 10 秒确实变价时判定停价。同价 Tick 不重置计时，首条报价仅用于建立基准。标记过期、闭市、人工停用和无新鲜参考行情时暂停判断；连接、心跳、合约同步不再报警。异常连续确认 ${esc(d.rules.alertPersistenceSeconds)} 秒确认异常，单项连续正常 ${esc(d.rules.recoveryPersistenceSeconds)} 秒确认恢复。</p><p>群通知按品种合并。同一品种首项确认异常时提醒一次，其余参考源偏离、停价和反复波动计入同一事件。全部异常恢复后观察 ${esc(d.rules.symbolQuietSeconds/60)} 分钟，核实行情正常后发送一条恢复通知，并列出本轮持续时间。仅重试最近 60 秒内的当前规则消息，旧规则和历史积压消息不补发。</p>`)+section('进行中的品种事件',table((d.symbolEpisodes??[]).map(e=>({symbol:e.symbol,'状态':e.quietSince?'恢复观察中':'异常','开始时间':new Date(e.since).toLocaleString('zh-CN'),'已经过':Math.max(0,Math.floor(((d.lastCheckAt??Date.now())-e.since)/60000))+' 分钟','涉及项目':e.conditions.join('、')})),['symbol','状态','开始时间','已经过','涉及项目']))+section('当前持续异常',table(d.incidents.map(i=>({name:i.name,condition:i.condition,since:new Date(i.openedAt).toLocaleString('zh-CN')})),['name','condition','since']))+section('通知记录',table(rows,fields,false,eventCell));
 if(d.lastCheckAt)$('checked').textContent='最近检测 '+new Date(d.lastCheckAt).toLocaleString('zh-CN');dataActions(rows,null);
 });}
function billContent(b){return `<div class="detail-grid">${Object.entries(b).filter(([k])=>k!=='details').map(([k,v])=>`<p>${esc(labels[k]??k)}：<b>${esc(value(v))}</b></p>`).join('')}</div>`+table(b.details??[],['description','type','rate','unit','volume']);}
$('result').onclick=async event=>{
 const replay=event.target.closest('[data-replay]');
 if(replay){
  const out=replay.closest('details').querySelector('[data-replay-result]');
  replay.disabled=true;
  try{
   const d=await api('/alerts/replay?'+new URLSearchParams({id:replay.dataset.replay,cursor:replay.dataset.cursor??'0'}));
   const rows=d.rows.map(t=>({'来源':t.source,'距报警（秒）':((t.received-d.at)/1000).toFixed(3),bid:t.bid,ask:t.ask,'源端时间':new Date(t.time).toISOString(),'接收时间':new Date(t.received).toISOString()}));
   const summary=new Map((d.sources??[]).map(s=>[s.source,s]));
   const relative=t=>t==null?'—':((t-d.at)/1000).toFixed(3);
   const coverage=d.sources?[...new Set(['lexapp','honorpro',...d.diagnostics.filter(s=>s.symbol).map(s=>s.source),...summary.keys()])].map(source=>{
    const s=summary.get(source);return {'来源':source,'报警前 Tick':s?.beforeTicks??0,'报警后 Tick':s?.afterTicks??0,
     '前一笔距报警（秒）':relative(s?.lastBefore),'后一笔距报警（秒）':relative(s?.firstAfter)};
   }):[];
   out.innerHTML='<p>报警前后各 30 秒 · 前段取自每源最近 500 条 Tick · '+(d.recording?'采集中':'已完成')+'</p>'+
    (coverage.length?table(coverage,['来源','报警前 Tick','报警后 Tick','前一笔距报警（秒）','后一笔距报警（秒）']):'')+
    d.diagnostics.map(s=>'<p>'+esc(diagnosticText(s))+'</p>').join('')+table(rows,['来源','距报警（秒）','bid','ask','源端时间','接收时间']);
   replay.dataset.cursor=d.next??'0';replay.textContent=d.next?'下一页 Tick':'重新读取回放';
  }catch(e){out.textContent=e.message;}finally{replay.disabled=false;}
  return;
 }
 const button=event.target.closest('[data-bill]');if(!button)return;button.disabled=true;try{const d=await api('/bill?'+new URLSearchParams({id:button.dataset.bill}));$('bill-detail').innerHTML=billContent(d.bill);$('bill-dialog').showModal();}catch(e){error(e.message);}finally{button.disabled=false;}};
$('bill-close').onclick=()=>$('bill-dialog').close();
async function activate(){
 view=location.hash.slice(1);if(!views[view])view='history';reset();pageLoading('');document.title='Market Monitor · '+views[view][0];$('title').textContent=views[view][0];$('subtitle').textContent=views[view][1];document.querySelectorAll('[data-view]').forEach(a=>a.classList.toggle('selected',a.dataset.view===view));
 $('history-controls').hidden=view!=='history';$('stats-controls').hidden=view!=='stats';$('source-label').hidden=view==='accounts'||view==='billing'||view==='alerts';$('refresh').hidden=view==='history'||view==='stats';$('query-controls').hidden=false;$('query-note').textContent='';$('refresh').textContent=view==='billing'?'刷新账单':view==='alerts'?'刷新报警':'刷新账户';
 if($('workspace').hidden)return;if(view==='alerts')await alerts();if(view==='accounts')await accounts();if(view==='billing')await billing();if(view==='history')await symbols();if(view==='stats'){$('notice').hidden=false;$('notice').textContent='选择账户后点击“计算统计”，读取该账户全部历史统计。当前账户若未启用 MetaStats，会显示真实原因。历史交易的时间范围按券商时间填写，最多查询 366 天。';}
}
async function unlock(){sources=(await api('/sources')).sources;$('portal-source').innerHTML=sources.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');$('login-panel').hidden=true;$('workspace').hidden=false;$('logout').hidden=publicRead;await activate();}
$('login-form').onsubmit=async e=>{e.preventDefault();const button=e.submitter;button.disabled=true;$('login-error').textContent='';try{await api('/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:$('access-token').value})});$('access-token').value='';await unlock();}catch(e){$('login-error').textContent=e.message;}finally{button.disabled=false;}};
$('logout').onclick=async()=>{controller?.abort();version++;symbolController?.abort();try{await api('/session',{method:'DELETE'});}finally{pageLoading('');locked();}};
$('refresh').onclick=()=>view==='billing'?billing():view==='alerts'?alerts():accounts();$('stats-query').onclick=stats;$('trade-query').onclick=()=>trades();$('open-query').onclick=()=>trades(0,true);$('history-query').onclick=()=>history();$('next-page').onclick=()=>nextAction?.();
$('portal-source').onchange=()=>{reset();pageLoading('');if(view==='history')symbols();};$('history-search').oninput=()=>{clearTimeout(symbolTimer);symbolTimer=setTimeout(symbols,180);};
$('history-kind').onchange=()=>{$('timeframe-label').hidden=$('history-kind').value==='ticks';$('history-time-label').textContent=$('history-kind').value==='ticks'?'起始时间（本地，可留空取最新）':'截止时间（本地，可留空取最新）';};
$('data-export').onclick=()=>{if(!exportRows.length)return;const fields=[...new Set(exportRows.flatMap(Object.keys))],csv=[fields,...exportRows.map(r=>fields.map(k=>r[k]??''))].map(row=>row.map(v=>'"'+String(typeof v==='object'?JSON.stringify(v):v).replace(/^[=+@\t\r]/,"'$&").replace(/"/g,'""')+'"').join(',')).join('\r\n');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));a.download=view+'-page.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
const toLocal=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19);$('trade-start').value=toLocal(new Date(Date.now()-30*86400000));$('trade-end').value=toLocal(new Date());
$('history-timeframe').innerHTML=['1m','2m','3m','4m','5m','6m','10m','12m','15m','20m','30m','1h','2h','3h','4h','6h','8h','12h','1d','1w','1mn'].map(v=>`<option>${v}</option>`).join('');window.addEventListener('hashchange',activate);
await activate();pageLoading('正在检查登录状态…');try{const d=await api('/session');publicRead=d.publicRead===true;if(d.authenticated)await unlock();else{locked();if(!d.configured)$('login-error').textContent='工作台尚未配置访问口令';}}catch(e){error(e.message);}finally{pageLoading('');}
