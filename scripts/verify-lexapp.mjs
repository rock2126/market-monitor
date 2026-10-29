// Read-only public App catalog and browser-facing push reconciliation.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import WebSocket from 'ws';
import {LexAppClient} from '../src/providers/lexapp-client.ts';
import {appSpecification} from '../src/providers/lexapp-model.ts';
import {comparisonIdentity} from '../src/providers/comparison-model.ts';
import {quoteState} from '../public/quote-math.js';
const base=new URL(process.argv[2]??'https://market-monitor.chenwei1996.com');
const api=new LexAppClient({LEXAPP_API_URL:'https://trade-app.trade777.online',LEXAPP_WS_URL:'https://trader-market-wss.trade777.online'});
const report={checkedAt:new Date().toISOString(),url:base.origin,source:'lexapp',verified:false};
async function get(route){const r=await fetch(new URL(route,base),{signal:AbortSignal.timeout(30000)});assert.ok(r.ok,'Monitor HTTP '+r.status);return r.json();}
async function until(read,predicate,timeout=180000){const deadline=Date.now()+timeout;let result;do{result=await read();if(predicate(result))return result;await new Promise(resolve=>setTimeout(resolve,3000));}while(Date.now()<deadline);throw Error('App catalog not ready');}
await get('/api/config');
const native=await api.instruments();
console.log(JSON.stringify({nativeCount:native.length,waitingForPublishedCatalog:true}));
const published=await until(()=>get('/api/contracts?source=lexapp&limit=20000'),data=>data.total===native.length);
assert.deepEqual(published.rows.map(r=>r.symbol).sort(),native.map(i=>i.symbol).sort());
for(const row of published.rows){const item=native.find(i=>i.symbol===row.symbol);assert.equal(row.raw.instrumentId,item.instrumentId);assert.equal(row.raw.symbol,row.symbol);assert.equal(row.digits,row.raw.digits);assert.equal(row.point,Number(row.raw.point));assert.equal(row.contractSize,Number(row.raw.contractSize));assert.equal(row.currencyBase,row.raw.baseCurrency);assert.equal(row.currencyProfit,row.raw.quoteCurrency);}
let config=await until(()=>get('/api/config'),c=>c.instruments.filter(i=>i.source==='lexapp').length===native.length,45000);
const groups=config.comparisons.filter(c=>c.members.some(m=>m.source==='lexapp'));
const specs=published.rows.map(row=>({row,identity:comparisonIdentity(appSpecification(row),'lexapp')}));
const expected=specs.filter(({identity})=>identity&&config.comparisons.some(c=>c.id===identity.id));
assert.equal(groups.length,expected.length);
report.catalog={native:native.length,published:published.total,selectable:config.instruments.filter(i=>i.source==='lexapp').length,comparisonGroups:groups.length,singleSource:native.length-groups.length,fieldsVerified:true};
console.log(JSON.stringify(report.catalog));
const probes=['XAUUSD','EURUSD','USDJPY','USDCAD'].map(code=>config.comparisons.find(g=>g.code===code));assert.ok(probes.every(g=>g?.members.some(m=>m.source==='lexapp')));
const symbols=probes.map(g=>g.members.find(m=>m.source==='lexapp').nativeSymbol),ids=native.filter(i=>symbols.includes(i.symbol)).map(i=>i.instrumentId);
const direct=[],seen=[],sockets=[];let errors=[];
const upstreamUrl=await api.ticketUrl();upstreamUrl.protocol='wss:';
const upstream=new WebSocket(upstreamUrl);sockets.push(upstream);
upstream.on('open',()=>upstream.send(JSON.stringify({action:'SUBSCRIBE',channel:'TICKER',instrumentIds:ids})));
upstream.on('message',raw=>{const m=JSON.parse(String(raw));if(m.type==='TICKER')direct.push(m);});
upstream.on('error',()=>errors.push('Direct App socket failed'));
const started=Date.now();
for(const group of probes){
 const url=new URL('/api/stream',base);url.protocol='wss:';url.searchParams.set('symbol',group.id);
 const socket=new WebSocket(url);sockets.push(socket);
 socket.on('message',raw=>{const packet=JSON.parse(String(raw));if(packet.type!=='ticks')return;for(const tick of packet.ticks??[])if(tick.source==='lexapp'&&tick.received>=started)seen.push({...tick,observed:Date.now()});});
 socket.on('error',()=>errors.push('Monitor App socket failed'));
}
await new Promise(resolve=>setTimeout(resolve,45000));for(const socket of sockets)socket.terminate();
const samples=probes.map(group=>{
 const ticks=seen.filter(t=>t.symbol===group.id);assert.ok(ticks.length>=2,group.code+': missing new App pushes');
 for(const tick of ticks){assert.equal(tick.original.transport,'Lex App WebSocket');assert.equal(tick.bid,Number(tick.original.bid));assert.equal(tick.ask,Number(tick.original.ask));assert.equal(tick.time,tick.original.time);if(tick.original.stale||tick.original.marketStatus==='STALE')assert.equal(quoteState(tick,tick.received),'stale');}
 const latest=ticks.at(-1),match=ticks.find(t=>direct.some(d=>d.instrumentId===t.original.instrumentId&&d.sourceTimeMsc===t.time&&d.bid===t.original.bid&&d.ask===t.original.ask&&d.stale===t.original.stale));
 assert.ok(match,group.code+': no direct source match');
 return {code:group.code,count:ticks.length,sourceStale:ticks.filter(t=>t.original.stale||t.original.marketStatus==='STALE').length,directMatch:true,lastAgeMs:Date.now()-latest.time,last:latest};
});
const status=await get('/api/providers/lexapp/status');
report.status=Object.fromEntries(['source','configured','enabled','connected','transport','upstreamMerged','catalogCount','reconnects','quoteCount','rejected','phase','syncError'].map(k=>[k,status[k]]));
report.samples=samples;report.errors=errors;report.verified=errors.length===0&&status.connected&&status.catalogCount===native.length&&samples.every(s=>s.directMatch&&s.lastAgeMs<15000);
await writeFile('evidence/lex-app-live-verification.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,samples:samples.map(({last,...rest})=>rest)},null,2));
if(!report.verified)process.exitCode=1;
