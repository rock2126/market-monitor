// Isolated workerd regression for retired sources; no upstream credentials or calls.
import assert from 'node:assert/strict';
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const directory=await mkdtemp(path.join(tmpdir(),'monitor-retired-'));
const retiredSources=['exness','easymarkets','lex'];
try{
 execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--outdir',directory],{stdio:'pipe'});
 const mf=new Miniflare({...convertV4MiniflareOptions({name:'monitor-retired',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'worker.js'),compatibilityDate:'2026-10-01',
  durableObjects:Object.fromEntries(['QuoteRoom','ContractStoreRoom','MetaApiControlRoom','MetaApiCatalogRoom','MetaApiSymbolRoom','MetaApiLiveRoom'].map((className,i)=>[['QUOTES','CONTRACTS','METAAPI','METAAPI_CATALOG','METAAPI_SYMBOLS','METAAPI_STREAM'][i],{className,useSQLite:true}])),
  bindings:{SOURCES:JSON.stringify([{id:'honorpro',name:'HonorPro MT5',contractSync:true,metaApi:true},{id:'vantage',name:'Vantage MT5',contractSync:true,metaApi:true}]),SYMBOLS:'XAUUSD',METAAPI_STREAMING:'false',METAAPI_POLL_MS:'1000',PORTAL_PUBLIC_READ:'true',INGEST_TOKEN:'fixture-admin',METAAPI_TOKEN:'fixture-token',METAAPI_ACCOUNTS_JSON:JSON.stringify({...Object.fromEntries(retiredSources.map(source=>[source,{accountId:'retired'}])),honorpro:{accountId:'active',region:'london',apiDomain:'agiliumtrade.ai',login:'123',server:'Fixture'}})},
  serviceBindings:{ASSETS:()=>new Response('fixture')},outboundService:request=>{
   const url=new URL(request.url);assert.ok(url.pathname.includes('/accounts/active'),'Retired source called upstream');
   if(url.pathname.endsWith('/accounts/active'))return Response.json({login:'123',server:'Fixture',state:'DEPLOYED',connectionStatus:'CONNECTED'});
   if(url.pathname.endsWith('/account-information'))return Response.json({login:'123',server:'Fixture'});
   if(url.pathname.endsWith('/symbols'))return Response.json(['XAUUSD.s']);
   if(url.pathname.endsWith('/specification'))return Response.json({symbol:'XAUUSD.s',digits:2,baseCurrency:'USD',profitCurrency:'USD',path:'Metals'});
   if(url.pathname.endsWith('/current-price'))return Response.json({symbol:'XAUUSD.s',bid:100,ask:101,time:new Date().toISOString()});
   throw Error('Unexpected fixture request');
  }
 }),unsafeInspectDurableObjects:true});
 try{
  const call=async(route,body)=>{const response=await mf.dispatchFetch('http://monitor.test'+route,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer fixture-admin'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json()};};
  const contracts=await mf.getDurableObjectNamespace('CONTRACTS'),store=contracts.get(contracts.idFromName('all'));
  for(const source of [...retiredSources,'honorpro'])await store.fetch('https://contracts/replace',{method:'POST',body:JSON.stringify({source,contracts:[{symbol:'XAUUSD',name:'Gold',digits:2,baseCurrency:'XAU',profitCurrency:'USD'}]})});
  const config=await call('/api/config');assert.equal(config.status,200);
  assert.deepEqual(config.data.sources.map(s=>s.id),['honorpro','vantage']);
  assert.equal(config.data.defaults.primary,'honorpro');
  assert.ok(config.data.instruments.every(i=>!retiredSources.includes(i.source)));
  assert.ok(config.data.comparisons.every(i=>i.members.every(m=>!retiredSources.includes(m.source))));
  for(const source of retiredSources){
   assert.equal((await call('/api/providers/metaapi/status?source='+source)).status,404);
   assert.equal((await call('/api/providers/metaapi/start?source='+source,{})).status,404);
   assert.equal((await call('/api/contracts?source='+source)).data.total,0);
   assert.equal((await call('/api/contracts/ingest',{source,contracts:[]})).status,400);
   assert.equal((await call('/api/contracts/sync',{sources:[source],symbols:[]})).status,400);
   assert.equal((await call('/api/watch',{symbol:source+':XAUUSD'})).status,404);
   assert.equal((await call('/api/portal/accounts?source='+source)).status,400);
  }
  assert.deepEqual((await call('/api/portal/sources')).data.sources.map(s=>s.id),['honorpro']);
  const quotes=await mf.getDurableObjectNamespace('QUOTES');
  const tick=source=>({source,symbol:'XAUUSD',time:Date.now(),received:Date.now(),bid:1,ask:2,point:.01});
  const history=await mf.unsafeGetDurableObjectStorage('monitor-retired','QuoteRoom',{name:'legacy-fixture'});
  for(const source of [...retiredSources,'honorpro'])await history.exec('INSERT OR REPLACE INTO histories VALUES(?,?)',source,JSON.stringify([tick(source)]));
  await mf.unsafeEvictDurableObject('monitor-retired','QuoteRoom',{name:'legacy-fixture'});
  const historyRoom=quotes.get(quotes.idFromName('legacy-fixture'));
  assert.deepEqual((await(await historyRoom.fetch('https://room/')).json()).ticks.map(t=>t.source),['honorpro']);
  const room=quotes.get(quotes.idFromName('XAUUSD'));
  await room.fetch('https://room/',{method:'POST',body:JSON.stringify([...retiredSources,'honorpro'].map(tick))});
  assert.ok((await call('/api/snapshot?symbol=XAUUSD')).data.ticks.every(t=>t.source==='honorpro'));
  // Existing objects must honor the Worker's new source list even if their
  // original environment still enables a now-retired provider.
  const retained=quotes.get(quotes.idFromName('old-environment'));
  await retained.fetch('https://room/',{method:'POST',body:JSON.stringify([tick('honorpro'),tick('vantage')])});
  assert.deepEqual(new Set((await(await retained.fetch('https://room/')).json()).ticks.map(t=>t.source)),new Set(['honorpro','vantage']));
  const filtered='https://room/?'+new URLSearchParams({allowed:JSON.stringify(['honorpro'])});
  assert.deepEqual((await(await retained.fetch(filtered)).json()).ticks.map(t=>t.source),['honorpro']);
  await retained.fetch('https://room/',{method:'POST',body:JSON.stringify([{...tick('vantage'),time:Date.now()+1}])});
  assert.ok((await(await retained.fetch('https://room/')).json()).ticks.every(t=>t.source==='honorpro'),'Retained environment must not restore removed quotes on the next write');
  const deadline=Date.now()+10000;let active;
  do{active=await call('/api/providers/metaapi/status?source=honorpro');if(active.data.phase==='connected')break;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<deadline);
  assert.equal(active.data.phase,'connected','Active provider must still connect');
  assert.equal((await call('/api/contracts?source=honorpro')).data.total,1);
  const unauthorized=await mf.dispatchFetch('http://monitor.test/api/providers/metaapi/reset?source=honorpro',{method:'POST',body:'{}'});
  assert.equal(unauthorized.status,401);
  assert.equal((await call('/api/providers/metaapi/reset?source=lex',{})).status,404);
  assert.equal((await call('/api/providers/metaapi/reset?source=honorpro',{symbols:[3]})).status,400);
  await store.fetch('https://contracts/replace',{method:'POST',body:JSON.stringify({source:'vantage',contracts:[{symbol:'EURUSD',name:'Euro',digits:5}]})});
  const last=Date.now();
  await room.fetch('https://room/',{method:'POST',body:JSON.stringify([{...tick('honorpro'),time:last,received:last},{...tick('vantage'),time:last,received:last}])});
  const reset=await call('/api/providers/metaapi/reset?source=honorpro',{});
  assert.equal(reset.status,200);assert.equal(reset.data.ok,true);assert.ok(reset.data.clearedTicks>0);
  assert.equal((await call('/api/contracts?source=honorpro')).data.total,0);
  assert.equal((await call('/api/contracts?source=vantage')).data.total,1,'Replacement cleanup must preserve the other catalog');
  assert.equal((await call('/api/providers/metaapi/status?source=honorpro')).data.enabled,false);
  assert.deepEqual((await call('/api/snapshot?symbol=XAUUSD')).data.ticks.map(t=>t.source),['vantage']);
  await room.fetch('https://room/',{method:'POST',body:JSON.stringify([{...tick('honorpro'),received:last}])});
  assert.ok((await call('/api/snapshot?symbol=XAUUSD')).data.ticks.every(t=>t.source==='vantage'),'Delayed old-account deliveries must stay cleared');
  assert.ok(!(await call('/api/config')).data.instruments.some(i=>i.source==='honorpro'));
  console.log('PASS: active MetaApi provider connects; retired sources hidden, blocked, and stored or incoming quotes filtered');
 }finally{await mf.dispose();}
}finally{await rm(directory,{recursive:true,force:true});}
