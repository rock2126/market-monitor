// Isolated Cloudflare runtime. Fixtures only; no external or trading endpoints.
import assert from 'node:assert/strict';
import {Miniflare,Response,WebSocketPair,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const directory=await mkdtemp(path.join(tmpdir(),'lexapp-test-'));
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--outdir',directory],{stdio:'pipe'});
const items=['EURUSD','USDJPY','XAUUSD'].map((symbol,i)=>({instrumentId:'fixture-'+i,symbol,displayName:symbol,assetClass:i<2?'FOREX':'COMMODITY',digits:i===0?5:3}));
const detail=item=>({...item,baseCurrency:item.symbol.slice(0,3),quoteCurrency:item.symbol.slice(3),point:String(10**-item.digits),contractSize:'100',minLot:'0.01',maxLot:'100',volumeStep:'0.01',margin:{currency:'USD',initial:'0',maintenance:'0'},swap:{longRate:'-1',shortRate:'2',mode:'POINTS'}});
const requests=[],tickets=new Set(),peers=[],subscriptions=[];let nextTicket=0,failDetail=true;
const mf=new Miniflare({...convertV4MiniflareOptions({name:'lexapp-test',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'worker.js'),compatibilityDate:'2026-10-01',
 durableObjects:Object.fromEntries(['QUOTES','CONTRACTS','LEXAPP_CATALOG','LEXAPP_STREAM'].map((name,i)=>[name,{className:['QuoteRoom','ContractStoreRoom','LexAppCatalogRoom','LexAppStreamRoom'][i],useSQLite:true}])),
 bindings:{SOURCES:JSON.stringify([{id:'lexapp',name:'Lex App ws',contractSync:true},{id:'vantage',name:'Vantage MT5'}]),SYMBOLS:'XAUUSD,EURUSD',INGEST_TOKEN:'fixture-admin',LEXAPP_API_URL:'https://app.fixture.test',LEXAPP_WS_URL:'https://ws.fixture.test'},
 serviceBindings:{ASSETS:()=>new Response('fixture')},
 outboundService:async request=>{
  const url=new URL(request.url);requests.push({host:url.hostname,path:url.pathname,method:request.method});
  assert.ok(!request.headers.has('Authorization'),'Public market requires no account credentials');
  if(url.hostname==='app.fixture.test'){
   if(url.pathname==='/api/front/market/instruments')return Response.json({code:0,data:{total:3,items,pageNo:1}});
   const item=items.find(i=>url.pathname.endsWith('/instruments/'+i.instrumentId));
   if(item){if(failDetail){failDetail=false;return new Response('private upstream details',{status:503});}return Response.json({code:0,data:detail(item)});}
   if(url.pathname.endsWith('/ws-ticket')){assert.equal(request.method,'POST');const ticket=String(++nextTicket).padStart(43,'a');tickets.add(ticket);return Response.json({code:0,data:{ticket,websocketPath:'/ws/v1/market',expiresAtMsc:Date.now()+30000}});}
  }
  if(url.hostname==='ws.fixture.test'&&url.pathname==='/ws/v1/market'){
   assert.ok(tickets.delete(url.searchParams.get('ticket')),'Reconnect must acquire a fresh single-use ticket');
   const pair=new WebSocketPair(),peer=pair[1];peer.accept();peers.push(peer);
   peer.addEventListener('message',event=>{
    const command=JSON.parse(event.data);assert.ok(['SUBSCRIBE','UNSUBSCRIBE','PING'].includes(command.action));
    if(command.action==='PING'){peer.send(JSON.stringify({type:'PONG'}));return;}
    assert.equal(command.channel,'TICKER');assert.ok(!command.period);
    subscriptions.push(command);
    peer.send(JSON.stringify({type:'ACK',action:command.action,channel:'TICKER',instrumentIds:command.instrumentIds}));
    if(command.action==='SUBSCRIBE')for(const id of command.instrumentIds){const item=items.find(i=>i.instrumentId===id);peer.send(JSON.stringify(ticker(item,Date.now(),1.1)));}
   });
   return new Response(null,{status:101,webSocket:pair[0]});
  }
  throw Error('Unexpected fixture request');
 }
}),unsafeInspectDurableObjects:true});
function ticker(item,time,bid,extra={}){return {type:'TICKER',instrumentId:item.instrumentId,priceBasis:'BID',bid:String(bid),ask:String(bid+.01),point:String(10**-item.digits),digits:item.digits,sourceTimeMsc:time,publishedTimeMsc:time,flags:['BID'],marketStatus:'OPEN',stale:false,...extra};}
async function call(route,body,auth=true){const r=await mf.dispatchFetch('https://monitor.test'+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...auth?{Authorization:'Bearer fixture-admin'}:{}},...body===undefined?{}:{body:JSON.stringify(body)}});return {status:r.status,data:await r.json()};}
async function until(read,predicate,timeout=30000){const deadline=Date.now()+timeout;let result;do{result=await read();if(predicate(result))return result;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<deadline);throw Error('Fixture state timeout '+JSON.stringify(result));}
try{
 assert.equal((await call('/api/providers/lexapp/start',{},false)).status,401);
 assert.equal((await call('/api/providers/lexapp/reset',{},false)).status,401);
 const summary=await call('/api/config?view=summary');assert.equal(summary.status,200);assert.equal(summary.data.sources[0].id,'lexapp');
 assert.ok(!('instruments' in summary.data)&&!('symbols' in summary.data),'Attribute page config must not load the full instrument universe');
 assert.ok(JSON.stringify(summary.data).length<2000);
 await until(()=>call('/api/providers/lexapp/status'),r=>r.data.syncError);
 assert.equal((await call('/api/contracts?source=lexapp')).data.total,0,'Failed catalog batch must not publish partial data');
 const catalog=await until(()=>call('/api/contracts?source=lexapp'),r=>r.data.total===3);
 assert.equal(catalog.data.rows.find(r=>r.symbol==='XAUUSD').raw.instrumentId,'fixture-2');
 const config=await call('/api/config');assert.equal(config.data.instruments.length,3);assert.ok(config.data.symbols.includes('lexapp:XAUUSD'));
 const invalid=await call('/api/watch',{symbol:'lexapp:NOTFOUND'});assert.equal(invalid.status,404);
 await call('/api/watch',{symbol:'lexapp:XAUUSD'});
 await until(()=>call('/api/snapshot?symbol=lexapp%3AXAUUSD'),r=>r.data.ticks.length>0);
 assert.equal(peers.length,1);assert.equal(nextTicket,1);
 // Background leases must outlive the browser and survive a subsequent page renewal.
 const streams=await mf.getDurableObjectNamespace('LEXAPP_STREAM'),stream=streams.get(streams.idFromName('lexapp-instruments-v2'));
 const contract=catalog.data.rows.find(r=>r.symbol==='XAUUSD');
 const batch=await stream.fetch('https://app/background-watch',{method:'POST',body:JSON.stringify([{symbol:'XAUUSD',row:contract}])});
 assert.deepEqual(await batch.json(),{XAUUSD:'subscribed'});
 const readLease=async()=>(await(await stream.fetch('https://app/status?symbol=XAUUSD')).json()).leaseUntil;
 const lease=await readLease();assert.ok(lease-Date.now()>290000);
 await stream.fetch('https://app/watch',{method:'POST',body:JSON.stringify({symbol:'XAUUSD',nativeSymbol:'XAUUSD',comparison:true})});
 assert.ok(await readLease()>=lease);
 const peer=peers[0],now=Date.now();
 peer.send(JSON.stringify(ticker(items[2],now,4000,{stale:true,marketStatus:'STALE'})));
 const pushed=await until(()=>call('/api/snapshot?symbol=lexapp%3AXAUUSD'),r=>r.data.ticks.some(t=>t.bid===4000));
 const sample=pushed.data.ticks.at(-1);assert.equal(sample.original.stale,true);assert.equal(sample.original.bid,'4000');assert.equal(sample.time,now);
 peer.send(JSON.stringify(ticker(items[2],now,4000,{stale:true,marketStatus:'STALE'})));
 peer.send(JSON.stringify(ticker(items[2],now-1,3999)));
 peer.send(JSON.stringify(ticker(items[2],now+100000,9999)));
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal((await call('/api/snapshot?symbol=lexapp%3AXAUUSD')).data.ticks.filter(t=>t.bid===4000).length,1);
 assert.ok(!(await call('/api/snapshot?symbol=lexapp%3AXAUUSD')).data.ticks.some(t=>t.bid===3999||t.bid===9999));
 peer.close(1000,'reconnect fixture');
 await until(async()=>peers.length,n=>n>=2);assert.equal(nextTicket,2);
 const status=(await call('/api/providers/lexapp/status')).data;assert.equal(status.connected,true);assert.equal(status.upstreamMerged,true);assert.ok(!JSON.stringify(status).includes('private upstream'));

 // A changed instrument ID must replace the cached subscription on lease renewal.
 const oldId=items[2].instrumentId;items[2]={...items[2],instrumentId:'replacement-gold'};
 const replaced=catalog.data.rows.map(row=>row.symbol==='XAUUSD'?{...row,raw:{...row.raw,instrumentId:items[2].instrumentId}}:row);
 await call('/api/contracts/ingest',{source:'lexapp',contracts:replaced});
 await call('/api/watch',{symbol:'lexapp:XAUUSD'});
 await until(()=>call('/api/snapshot?symbol=lexapp%3AXAUUSD'),r=>r.data.ticks.some(t=>t.original.instrumentId==='replacement-gold'));
 await stream.fetch('https://app/background-watch',{method:'POST',body:JSON.stringify([{symbol:'XAUUSD',row:replaced.find(r=>r.symbol==='XAUUSD')}])});
 assert.ok(subscriptions.some(s=>s.action==='UNSUBSCRIBE'&&s.instrumentIds.includes(oldId)));
 assert.ok(subscriptions.some(s=>s.action==='SUBSCRIBE'&&s.instrumentIds.includes('replacement-gold')));

 // Reset removes old IDs, errors, jobs and source quotes; other sources survive.
 await call('/api/ingest',[{source:'vantage',symbol:'lexapp:XAUUSD',bid:99,ask:100,point:.001,time:Date.now()}]);
 peers.at(-1).send(JSON.stringify({type:'ERROR',code:'INVALID_SUBSCRIPTION',instrumentId:'replacement-gold'}));
 await until(()=>call('/api/providers/lexapp/status'),r=>Object.values(r.data.symbolErrors).some(e=>e.includes('INVALID_SUBSCRIPTION')));
 const reset=await call('/api/providers/lexapp/reset',{});assert.equal(reset.status,200);assert.equal(reset.data.enabled,false);assert.ok(reset.data.clearedTargets>0);assert.ok(reset.data.clearedTicks>0);
 const clean=(await call('/api/providers/lexapp/status')).data;assert.equal(clean.enabled,false);assert.equal(clean.connected,false);assert.equal(clean.activeSymbols,0);assert.deepEqual(clean.symbolErrors,{});assert.equal(clean.catalogCount,0);assert.equal(clean.syncError,undefined);
 assert.equal((await call('/api/contracts?source=lexapp')).data.total,0);
 assert.ok(!(await call('/api/contracts/jobs')).data.jobs.some(j=>j.source==='lexapp'));
 const quotes=await mf.getDurableObjectNamespace('QUOTES'),room=quotes.get(quotes.idFromName('lexapp:XAUUSD'));
 assert.deepEqual((await(await room.fetch('https://room/')).json()).ticks.map(t=>t.source),['vantage']);
 await room.fetch('https://room/',{method:'POST',body:JSON.stringify([sample])});
 assert.deepEqual((await(await room.fetch('https://room/')).json()).ticks.map(t=>t.source),['vantage'],'Late pre-reset deliveries must not restore deleted App quotes');
 const catalogStorage=await mf.unsafeGetDurableObjectStorage('lexapp-test','LexAppCatalogRoom',{name:'lexapp-instruments-v2'});
 for(const table of ['app_queue','app_staging'])assert.equal((await catalogStorage.exec('SELECT count(*) AS n FROM '+table))[0].n,0);
 await call('/api/providers/lexapp/start',{});
 const rebuilt=await until(()=>call('/api/contracts?source=lexapp'),r=>r.data.total===3);assert.equal(rebuilt.data.rows.find(r=>r.symbol==='XAUUSD').raw.instrumentId,'replacement-gold');
 await call('/api/watch',{symbol:'lexapp:XAUUSD'});
 await until(()=>call('/api/snapshot?symbol=lexapp%3AXAUUSD'),r=>r.data.ticks.some(t=>t.source==='lexapp'&&t.original.instrumentId==='replacement-gold'));
 await call('/api/providers/lexapp/stop',{});const requestCount=requests.length;
 await call('/api/config');await new Promise(resolve=>setTimeout(resolve,1500));assert.equal(requests.length,requestCount);assert.equal((await call('/api/providers/lexapp/status')).data.enabled,false);
 console.log('PASS: Lex App atomic catalog, public tickets, native mapping, push quotes, stale/cursor rejection, reconnect, instrument-ID replacement, protected reset, queue/job/quote cleanup, late-delivery rejection, source isolation and fresh rebuild');
}finally{await mf.dispose();await rm(directory,{recursive:true,force:true});}
