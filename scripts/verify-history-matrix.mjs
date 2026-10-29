// Read-only production coverage of every history timeframe exposed by the UI.
// One request at a time per source, with at most three sources in parallel.
import {readFile,writeFile} from 'node:fs/promises';
const resume=process.argv.includes('--resume');
const base=process.argv.slice(2).find(a=>!a.startsWith('--'))??'https://market-monitor.chenwei1996.com';
const frames=['1m','2m','3m','4m','5m','6m','10m','12m','15m','20m','30m','1h','2h','3h','4h','6h','8h','12h','1d','1w','1mn'];
const ui=await readFile('public/portal.js','utf8');
if(!ui.includes(JSON.stringify(frames).replaceAll('"',"'")))throw Error('UI timeframe list changed; update verification matrix');
const file='evidence/history-matrix.json';
const report=resume?JSON.parse(await readFile(file,'utf8')):{startedAt:new Date().toISOString(),base,limit:100,scope:'One native gold symbol per MT5 source; all UI candle timeframes and five-minute historical Tick window',timeframes:frames,results:[],retries:[],sources:[]};
if(resume&&(report.results.length!==132||report.base!==base))throw Error('Resume requires a complete matrix for the same site');
let checkpoint=Promise.resolve();
function save(){const snapshot=JSON.stringify(report,null,2)+'\n';checkpoint=checkpoint.then(()=>writeFile(file,snapshot));return checkpoint;}
async function call(route){
 const began=performance.now();
 try{const response=await fetch(base+'/api/portal'+route,{signal:AbortSignal.timeout(95000),cache:'no-store'});const data=await response.json();return {status:response.status,ms:Math.round(performance.now()-began),data};}
 catch(error){return {status:0,ms:Math.round(performance.now()-began),data:{code:error.name,message:error.message}};}
}
if(!resume){
const list=await call('/sources');
if(list.status!==200||list.data.sources?.length!==6)throw Error('Expected six configured MT5 sources');
for(const source of list.data.sources){
 let symbols=await call('/symbols?'+new URLSearchParams({source:source.id,q:'XAUUSD'}));
 if(symbols.status===200&&!symbols.data.rows?.length)symbols=await call('/symbols?'+new URLSearchParams({source:source.id,q:'GOLD'}));
 const symbol=symbols.data.rows?.find(r=>/^(?:XAUUSDm?|GOLD_?)$/i.test(r.symbol))??symbols.data.rows?.find(r=>/^XAUUSD/i.test(r.symbol));
 if(symbols.status!==200||!symbol)throw Error('No native gold symbol: '+source.id);
 report.sources.push({...source,symbol:symbol.symbol});
}
await save();
}
async function check(source,kind,timeframe,startTime){
 const q={source:source.id,symbol:source.symbol,kind,timeframe,limit:'100',...startTime?{startTime}:{}};
 const response=await call('/history?'+new URLSearchParams(q)),data=response.data,rows=data.rows??[];
 const issues=[];
 if(response.status===200){
  if(!Array.isArray(data.rows))issues.push('rows missing');
  if(rows.length>100)issues.push('row limit exceeded');
  if(rows.some(r=>r.symbol!==source.symbol))issues.push('wrong native symbol');
  if(rows.some(r=>!Number.isFinite(Date.parse(r.time))||!r.time.endsWith('Z')))issues.push('invalid UTC time');
  if(kind==='candles'){
   if(rows.some(r=>!['open','high','low','close'].every(k=>Number.isFinite(r[k]))||r.high<Math.max(r.open,r.close,r.low)||r.low>Math.min(r.open,r.close,r.high)))issues.push('invalid OHLC');
   if(new Set(rows.map(r=>r.time)).size!==rows.length)issues.push('duplicate candle');
   if(rows.some(r=>r.timeframe&&r.timeframe!==timeframe))issues.push('wrong timeframe');
  }else if(rows.some(r=>!Number.isFinite(r.bid)||!Number.isFinite(r.ask)||r.ask<r.bid))issues.push('invalid bid/ask');
 }
 const times=rows.map(r=>Date.parse(r.time)).filter(Number.isFinite);
 const result={source:source.id,symbol:source.symbol,kind,timeframe:kind==='candles'?timeframe:null,...startTime?{startTime}:{},status:response.status,ms:response.ms,count:rows.length,outcome:response.status!==200?'error':issues.length?'invalid':rows.length?'data':'empty',...times.length?{firstTime:new Date(Math.min(...times)).toISOString(),lastTime:new Date(Math.max(...times)).toISOString()}:{},...data.next?{next:data.next}:{},...issues.length?{issues}:{},...response.status!==200?{code:data.code,message:data.message??data.error,upstreamStatus:data.upstreamStatus}:{}};
 return result;
}
if(!resume){
let sourceIndex=0;
await Promise.all(Array.from({length:3},async()=>{
 while(sourceIndex<report.sources.length){
  const source=report.sources[sourceIndex++];
  for(const timeframe of frames){
   const result=await check(source,'candles',timeframe);
   report.results.push(result);
   await save();
   console.log(`${report.results.length}/132 ${result.source} ${timeframe} ${result.status} ${result.count}rows ${result.ms}ms ${result.outcome}`);
  }
  const result=await check(source,'ticks','1m',new Date(Date.now()-300000).toISOString());
  report.results.push(result);await save();
  console.log(`${report.results.length}/132 ${result.source} Tick ${result.status} ${result.count}rows ${result.ms}ms ${result.outcome}`);
 }
}));
}
// Retest slow calls and one representative per source/error code. An identical
// repeated failure is sufficient to confirm persistence without hammering MT5.
const errorKey=r=>r.source+':'+r.code;
const confirmedErrors=new Set(report.retries.filter(r=>r.outcome==='error').map(errorKey));
report.retryPolicy='Repeat slow calls and one representative per source/error code; all 132 baseline cases are always executed.';
for(const result of report.results.filter(r=>r.outcome==='error'||r.outcome==='invalid'||r.ms>10000)){
 if(report.retries.some(r=>r.source===result.source&&r.kind===result.kind&&r.timeframe===result.timeframe))continue;
 if(result.outcome==='error'&&confirmedErrors.has(errorKey(result)))continue;
 const source=report.sources.find(s=>s.id===result.source);
 const retry=await check(source,result.kind,result.timeframe??'1m',result.startTime);
 report.retries.push(retry);
 if(retry.outcome==='error')confirmedErrors.add(errorKey(retry));
 await save();
 console.log(`retry ${retry.source} ${retry.timeframe??'Tick'} ${retry.status} ${retry.count}rows ${retry.ms}ms ${retry.outcome}`);
}
report.finishedAt=new Date().toISOString();
report.summary=report.sources.map(source=>{
 const rows=report.results.filter(r=>r.source===source.id),candles=rows.filter(r=>r.kind==='candles'),ms=candles.map(r=>r.ms).sort((a,b)=>a-b);
 return {source:source.id,symbol:source.symbol,candleQueries:candles.length,candlesWithData:candles.filter(r=>r.outcome==='data').length,emptyCandles:candles.filter(r=>r.outcome==='empty').map(r=>r.timeframe),errors:rows.filter(r=>r.outcome==='error'||r.outcome==='invalid'),minMs:ms[0],medianMs:ms[Math.floor(ms.length/2)],p95Ms:ms[Math.ceil(ms.length*.95)-1],maxMs:ms.at(-1),tick:rows.find(r=>r.kind==='ticks')};
});
await save();
console.log(JSON.stringify(report.summary,null,2));
process.exitCode=report.results.some(r=>r.outcome==='error'||r.outcome==='invalid')?1:0;
