// Read-only production probe. Credentials and financial account state are not collected.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import WebSocket from 'ws';
const base=new URL(process.argv[2]??'https://market-monitor.chenwei1996.com');
async function json(route){const r=await fetch(new URL(route,base),{signal:AbortSignal.timeout(15000)});assert.ok(r.ok,`HTTP ${r.status}`);return r.json();}
const config=await json('/api/config');
const yen=config.comparisons.find(g=>g.code==='USDJPY');assert.ok(yen);
const before=await Promise.all(['exness','honorpro'].map(async source=>{const d=await json('/api/providers/metaapi/status?source='+source);return {source,reconnects:d.reconnects??0,connectedAt:d.connectedAt};}));
const started=Date.now();
async function probe(symbol){
 const url=new URL('/api/stream',base);url.protocol='wss:';url.searchParams.set('symbol',symbol);
 const socket=new WebSocket(url),samples=[],counts={exness:0,honorpro:0};let error;
 await new Promise(resolve=>{
  const timer=setTimeout(()=>{socket.close();resolve();},30000);
  socket.on('message',raw=>{
   const packet=JSON.parse(String(raw));if(packet.type!=='ticks')return;
   for(const tick of packet.ticks??[]){
    if(!['exness','honorpro'].includes(tick.source)||tick.original?.transport!=='MetaApi WebSocket'||tick.received<started)continue;
    assert.equal(tick.bid,tick.original.bid);assert.equal(tick.ask,tick.original.ask);assert.equal(tick.time,tick.original.time);
    counts[tick.source]++;samples.push({source:tick.source,nativeSymbol:tick.original.nativeSymbol,bid:tick.bid,ask:tick.ask,time:tick.time,received:tick.received,broadcast:packet.serverTime,observed:Date.now(),transport:tick.original.transport,event:tick.original.streamEvent});
   }
  });
  socket.on('error',()=>{error='Browser-facing stream connection failed';clearTimeout(timer);resolve();});
 });
 socket.terminate();return {symbol,counts,error,samples};
}
const probes=await Promise.all([probe('XAUUSD'),probe(yen.id)]);
const statuses=await Promise.all(['exness','honorpro'].map(async source=>{
 const d=await json('/api/providers/metaapi/status?source='+source);
 return Object.fromEntries(['source','transport','streaming','connected','phase','quoteCount','reconnects','identityVerified','upstreamIntervalMs','requestedIntervalMs','perTickEnabled','lastQuoteAt','lastReceivedAt','symbolErrors'].map(k=>[k,d[k]]));
}));
const connectionsStable=statuses.every(s=>s.reconnects<=(before.find(b=>b.source===s.source)?.reconnects??0)+1);
const verified=connectionsStable&&statuses.every(s=>s.connected&&s.streaming&&s.identityVerified)&&probes.every(p=>!p.error&&Object.values(p.counts).every(n=>n>=2));
const report={verifiedAt:new Date().toISOString(),url:base.origin,realSample:true,before,statuses,connectionsStable,probes,verified,perTickVerified:verified&&statuses.every(s=>s.perTickEnabled)};
await writeFile(new URL('../evidence/metaapi-live-streaming.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,probes:probes.map(p=>({...p,samples:p.samples.slice(-2)}))},null,2));
if(!report.verified)process.exitCode=1;
