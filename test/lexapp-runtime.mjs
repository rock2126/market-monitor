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
 bindings:{SOURCES:JSON.stringify([{id:'lexapp',name:'Lex App ws',contractSync:true}]),SYMBOLS:'XAUUSD,EURUSD',INGEST_TOKEN:'fixture-admin',LEXAPP_API_URL:'https://app.fixture.test',LEXAPP_WS_URL:'https://ws.fixture.test'},
 serviceBindings:{ASSETS:()=>new Response('fixture')},
 outboundService:async request=>{
  const url=new URL(request.url);requests.push({host:url.hostname,path:url.pathname,method:request.method});
  assert.ok(!request.headers.has('Authorization'),'Public market requires no account credentials');
  if(url.hostname==='app.fixture.test'){
   if(url.pathname==='/api/cfd/v1/market/instruments')return Response.json({code:0,data:{total:3,items,pageNo:1}});
   const item=items.find(i=>url.pathname.endsWith('/instruments/'+i.instrumentId));
   if(item){if(failDetail){failDetail=false;return new Response('private upstream details',{status:503});}return Response.json({code:0,data:detail(item)});}
   if(url.pathname.endsWith('/ws-ticket')){assert.equal(request.method,'POST');const ticket=String(++nextTicket).padStart(43,'a');tickets.add(ticket);return Response.json({code:0,data:{ticket,websocketPath:'/ws/cfd/v1/market',expiresAtMsc:Date.now()+30000}});}
  }
  if(url.hostname==='ws.fixture.test'&&url.pathname==='/ws/cfd/v1/market'){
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
 await call('/api/providers/lexapp/stop',{});const requestCount=requests.length;
 await call('/api/config');await new Promise(resolve=>setTimeout(resolve,1500));assert.equal(requests.length,requestCount);assert.equal((await call('/api/providers/lexapp/status')).data.enabled,false);
 console.log('PASS: Lex App catalog retry/atomic publish, public tickets, native mapping, push-only quotes, stale flags, duplicate/time rejection, fresh-ticket reconnect and stop isolation');
}finally{await mf.dispose();await rm(directory,{recursive:true,force:true});}
