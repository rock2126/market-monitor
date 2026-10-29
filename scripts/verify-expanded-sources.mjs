// Real read-only production checks. No synthetic production ticks or trading calls.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import WebSocket from 'ws';
import {normalizeMetaApiContract} from '../src/providers/metaapi-model.ts';
const base=new URL(process.argv[2]??'https://market-monitor.chenwei1996.com');
const added=['vantage','xm','lex','easymarkets'],all=['exness','honorpro',...added];
async function get(route){const r=await fetch(new URL(route,base),{signal:AbortSignal.timeout(120000)});assert.ok(r.ok,`Monitor HTTP ${r.status}`);return r.json();}
let config;const readyDeadline=Date.now()+45000;
do{config=await get('/api/config');if(added.every(source=>config.instruments.some(i=>i.source===source)))break;await new Promise(resolve=>setTimeout(resolve,3000));}while(Date.now()<readyDeadline);
const quotesOnly=process.argv.includes('--quotes-only');
const previous=quotesOnly?JSON.parse(await readFile('evidence/expanded-sources-live.json','utf8')):null;
const report={checkedAt:new Date().toISOString(),url:base.origin,contracts:previous?.contracts??[],contractsVerifiedAt:previous?.contractsVerifiedAt??previous?.checkedAt??new Date().toISOString(),comparisons:config.comparisons.length,probes:[]};
if(!quotesOnly)for(const source of added){
 const native=JSON.parse(await readFile(`.private/metaapi-specifications-${source}.json`,'utf8'));
 const published=await get('/api/contracts?'+new URLSearchParams({source,limit:'20000'}));
 const expected=new Map(native.map(spec=>[spec.symbol,normalizeMetaApiContract(spec,source)]));
 assert.equal(published.total,expected.size);assert.equal(published.rows.length,expected.size);
 for(const row of published.rows){const original=expected.get(row.symbol);assert.ok(original);for(const [key,value] of Object.entries(original))assert.deepEqual(row[key],value,source+':'+row.symbol+':'+key);}
 assert.equal(config.instruments.filter(i=>i.source===source).length,expected.size);
 report.contracts.push({source,native:native.length,published:published.total,selectable:expected.size,allFieldsVerified:true});
 console.log(JSON.stringify(report.contracts.at(-1)));
}
const probes=['XAUUSD','USDJPY','USDCAD'].map(code=>config.comparisons.find(g=>g.code===code));
assert.ok(probes.every(Boolean));
for(const group of probes)assert.ok(all.every(source=>group.members.some(m=>m.source===source)),group.code+': missing comparison member');
async function probe(group){
 const url=new URL('/api/stream',base);url.protocol='wss:';url.searchParams.set('symbol',group.id);
 const socket=new WebSocket(url),counts=Object.fromEntries(all.map(source=>[source,0])),latest={},started=Date.now();let error;
 await new Promise(resolve=>{
  const timer=setTimeout(()=>{socket.close();resolve();},45000);
  socket.on('message',raw=>{
   try{
    const packet=JSON.parse(String(raw));if(packet.type!=='ticks')return;
    for(const tick of packet.ticks??[]){
     if(!all.includes(tick.source)||tick.received<started||tick.original?.transport!=='MetaApi WebSocket')continue;
     assert.equal(tick.bid,tick.original.bid);assert.equal(tick.ask,tick.original.ask);assert.equal(tick.time,tick.original.time);
     assert.equal(tick.original.nativeSymbol,group.members.find(m=>m.source===tick.source).nativeSymbol);
     assert.ok(tick.ask>=tick.bid&&tick.bid>0);counts[tick.source]++;
     latest[tick.source]={bid:tick.bid,ask:tick.ask,time:tick.time,received:tick.received,nativeSymbol:tick.original.nativeSymbol};
    }
   }catch(e){error=e.message;clearTimeout(timer);resolve();}
  });
  socket.on('error',()=>{error='Browser-facing WebSocket failed';clearTimeout(timer);resolve();});
 });
 socket.terminate();return {code:group.code,symbol:group.id,counts,latest,error};
}
report.probes=await Promise.all(probes.map(probe));
report.statuses=await Promise.all(all.map(async source=>{
 const status=await get('/api/providers/metaapi/status?source='+source);
 return Object.fromEntries(['source','configured','connected','identityVerified','phase','catalogCount','syncError','streaming','upstreamIntervalMs','perTickEnabled','reconnects','lastQuoteAt'].map(key=>[key,status[key]]));
}));
report.verified=report.contracts.every(c=>c.allFieldsVerified)&&report.statuses.every(s=>s.configured&&s.connected&&s.identityVerified)&&report.probes.every(p=>!p.error&&all.every(source=>p.counts[source]>=2&&Date.now()-p.latest[source].time<15000));
await writeFile('evidence/expanded-sources-live.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,probes:report.probes.map(p=>({code:p.code,counts:p.counts,error:p.error}))},null,2));
if(!report.verified)process.exitCode=1;
