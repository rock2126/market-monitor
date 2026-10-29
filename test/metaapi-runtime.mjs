// Isolated workerd integration with protocol fixtures. Never calls MetaApi or uses real credentials.
import assert from 'node:assert/strict';
import {Miniflare,Response,WebSocketPair,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const directory=await mkdtemp(path.join(tmpdir(),'market-monitor-test-'));
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--outdir',directory],{stdio:'pipe'});
const fixtures=Array.from({length:10},(_,i)=>({symbol:i===0?'EURUSDm':`TEST${i}`,digits:5,contractSize:100000,baseCurrency:'EUR',profitCurrency:'USD',marginCurrency:'EUR',minVolume:.01,maxVolume:100,volumeStep:.01,swapLong:-1,swapShort:2,tradeMode:i===2?'SYMBOL_TRADE_MODE_DISABLED':'SYMBOL_TRADE_MODE_FULL',priceCalculationMode:'SYMBOL_CALC_MODE_FOREX',swapMode:'SYMBOL_SWAP_MODE_POINTS',swapRates:[0,1,1,3,1,1,0],swapRollover3Days:'WEDNESDAY',initialMargin:0,maintenanceMargin:0,quoteSessions:{MONDAY:[{from:'01:05:00.000',to:'23:54:59.999'}]},tradeSessions:{MONDAY:[]}}));
const instances=[];
let priceTime=Date.now(),failSpec=false,holdSpec=false,blockedSpecStarted=false,releaseSpec,transientSpec=false;
async function runtime({configured=true,wrongIdentity=false,undeployed=false,multiAccount=false,missingHonor=false,streaming=false,streamHelloDelay=20,newBrokers=false}={}){
 const requests=[],streamPeers=[],streamRequests=[];
 const mf=new Miniflare({...convertV4MiniflareOptions({name:'monitor-test',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'worker.js'),compatibilityDate:'2026-10-01',
  durableObjects:Object.fromEntries(['QuoteRoom','ContractStoreRoom','MetaApiControlRoom','MetaApiCatalogRoom','MetaApiSymbolRoom','MetaApiLiveRoom'].map((className,i)=>[['QUOTES','CONTRACTS','METAAPI','METAAPI_CATALOG','METAAPI_SYMBOLS','METAAPI_STREAM'][i],{className,useSQLite:true}])),
  bindings:{METAAPI_STREAMING:String(streaming),INGEST_TOKEN:'runtime-test-admin',SOURCES:JSON.stringify([{id:'exness',name:'Exness MT5',contractSync:true},...((multiAccount||missingHonor)?[{id:'honorpro',name:'HonorPro MT5',contractSync:true}]:[]),...(newBrokers?['vantage','xm','lex','easymarkets'].map(id=>({id,name:id,contractSync:true})):[])]),SYMBOLS:'EURUSD,BTCUSD',METAAPI_POLL_MS:'1000',
   ...(configured?{...((multiAccount||newBrokers)?{METAAPI_ACCOUNTS_JSON:JSON.stringify({...multiAccount?{honorpro:{accountId:'fixture-honor',region:'london',apiDomain:'agiliumtrade.ai',login:'67890',server:'HonorPro-Fixture'}}:{},...newBrokers?Object.fromEntries(['vantage','xm','lex','easymarkets'].map(source=>[source,{accountId:'fixture-'+source,region:'london',apiDomain:'agiliumtrade.ai',login:'source-'+source,server:source+'-Fixture'}])):{}})}:{}),METAAPI_TOKEN:'fixture-token',METAAPI_ACCOUNT_ID:'fixture-account',METAAPI_REGION:'london',METAAPI_DOMAIN:'agiliumtrade.ai',METAAPI_EXPECTED_LOGIN:'12345',METAAPI_EXPECTED_SERVER:'Fixture-MT5'}:{})},
  serviceBindings:{ASSETS:()=>new Response('test asset')},
  outboundService:async request=>{
   const url=new URL(request.url);requests.push(url.pathname);
   if(url.pathname==='/ws/'){
    assert.equal(url.searchParams.get('auth-token'),'fixture-token');assert.equal(url.searchParams.get('EIO'),'3');
    const pair=new WebSocketPair(),peer=pair[1];peer.accept();streamPeers.push(peer);let packetIndex=-1,accountId;
    const streamInstance=url.hostname.includes('london-b.')?1:0;
    function send(event,data){peer.send('42'+JSON.stringify([event,{index:++packetIndex,data:[JSON.stringify(data)]}]));}
    peer.addEventListener('message',event=>{
     const frame=String(event.data);if(frame==='2'){peer.send('3');return;}
     if(!frame.startsWith('42'))return;
     const [name,envelope]=JSON.parse(frame.slice(2)),body=envelope.data[0];assert.equal(name,'request');
     assert.equal(body.instanceIndex,streamInstance);
     assert.ok(['subscribe','synchronize','subscribeToMarketData','unsubscribeFromMarketData','refreshMarketDataSubscriptions'].includes(body.type));streamRequests.push(body.type);
     accountId=body.accountId;
     send('response',{accountId,requestId:body.requestId,type:'response'});
     if(body.type==='subscribe')send('synchronization',{accountId,type:'authenticated',sessionId:body.sessionId,instanceIndex:streamInstance,host:'fixture-host'});
     if(body.type==='synchronize'){assert.ok(Date.now()-Date.parse(body.startingDealTime)<5000);assert.equal(body.host,'fixture-host');}
     if(body.type==='subscribeToMarketData')send('synchronization',{accountId,type:'prices',instanceIndex:streamInstance,prices:[{symbol:body.symbol,bid:1.11,ask:1.12,time:new Date().toISOString()}]});
    });
    setTimeout(()=>{peer.send('0'+JSON.stringify({sid:'fixture',pingInterval:30000,pingTimeout:30000}));peer.send('40');},streamHelloDelay);
    return new Response(null,{status:101,webSocket:pair[0]});
   }
   assert.equal(request.headers.get('auth-token'),'fixture-token');
   assert.ok(['mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai','mt-client-api-v1.london.agiliumtrade.ai'].includes(url.hostname));
   const honor=url.pathname.includes('/accounts/fixture-honor'),newBroker=url.pathname.match(/\/accounts\/fixture-(vantage|xm|lex|easymarkets)(?:\/|$)/)?.[1];
   if(newBroker&&url.pathname.endsWith('/accounts/fixture-'+newBroker))return Response.json({login:'source-'+newBroker,server:newBroker+'-Fixture',quoteStreamingIntervalInSeconds:2.5,state:'DEPLOYED',connectionStatus:'CONNECTED'});
   const accountFixtures=fixtures.map(s=>s.symbol==='TEST4'?{...s,symbol:honor?'USDJPY.s':'USDJPYm',baseCurrency:'USD',profitCurrency:'JPY',digits:3,path:'Standard\\Forex\\Major'}:honor&&s.symbol==='EURUSDm'?{...s,symbol:'EURUSD.s'}:s);
   if(url.pathname.endsWith('/accounts/fixture-honor'))return Response.json({login:'67890',server:'HonorPro-Fixture',state:'DEPLOYED',connectionStatus:'CONNECTED'});
   if(url.pathname.endsWith('/accounts/fixture-account'))return Response.json({login:'12345',server:'Fixture-MT5',quoteStreamingIntervalInSeconds:0,state:undeployed?'UNDEPLOYED':'DEPLOYED',connectionStatus:undeployed?'DISCONNECTED':'CONNECTED'});
   if(newBroker&&url.pathname.endsWith('/account-information'))return Response.json({login:'source-'+newBroker,server:newBroker+'-Fixture'});
   if(url.pathname.endsWith('/account-information'))return Response.json({login:wrongIdentity?99999:honor?67890:12345,server:honor?'HonorPro-Fixture':'Fixture-MT5'});
   if(url.pathname.endsWith('/symbols'))return Response.json(accountFixtures.map(s=>s.symbol));
   if(url.pathname.endsWith('/specification')){
    const symbol=decodeURIComponent(url.pathname.split('/').at(-2));
    if(holdSpec&&symbol==='TEST1'){
     blockedSpecStarted=true;await new Promise(resolve=>{releaseSpec=resolve;});
    }
    if(transientSpec&&symbol==='TEST1'){transientSpec=false;return new Response('temporary private upstream response',{status:504});}
    if(failSpec&&symbol==='TEST1')return new Response('private upstream response',{status:400});
    return Response.json(accountFixtures.find(s=>s.symbol===symbol));
   }
   if(url.pathname.endsWith('/current-price')){const symbol=decodeURIComponent(url.pathname.split('/').at(-2));return Response.json({symbol,bid:symbol==='TEST3'?0:honor?2.08:1.08,ask:symbol==='TEST3'?0:honor?2.0801:1.0801,time:new Date(priceTime).toISOString(),brokerTime:'2026-10-28 00:00:00'});}
   throw Error('Unexpected fixture request');
  }
 }),unsafeInspectDurableObjects:true});
 instances.push(mf);
 async function call(route,body,authorized=true){const response=await mf.dispatchFetch('http://monitor.test'+route,{method:body===undefined?'GET':'POST',headers:{...(authorized?{Authorization:'Bearer runtime-test-admin'}:{}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json()};}
 return {mf,call,requests,streamPeers,streamRequests};
}
async function until(read,predicate){const deadline=Date.now()+15000;let result;do{result=await read();if(predicate(result))return result;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<deadline);throw Error('Timed out waiting for fixture state: '+JSON.stringify(result));}
try{
 const realtime=await runtime({streaming:true,streamHelloDelay:500});await realtime.call('/api/providers/metaapi/start',{});
 await until(()=>realtime.call('/api/contracts/status'),r=>r.data.jobs[0]?.status==='completed');
 await realtime.call('/api/watch',{symbol:'EURUSD'});
 await until(async()=>realtime.streamPeers.length,n=>n===1);
 await realtime.call('/api/watch',{symbol:'EURUSD'});await realtime.call('/api/watch',{symbol:'EURUSD'});
 assert.equal(realtime.streamPeers.length,1,'Renewals while authenticating must reuse the open socket');
 const pushed=await until(()=>realtime.call('/api/snapshot?symbol=EURUSD'),r=>r.data.ticks.some(t=>t.original.transport==='MetaApi WebSocket'));
 assert.equal(pushed.data.ticks.at(-1).bid,1.11);assert.ok(!realtime.requests.some(p=>p.endsWith('/current-price')));
 const statusStream=await realtime.call('/api/providers/metaapi/status');assert.equal(statusStream.data.streaming,true);assert.equal(statusStream.data.perTickEnabled,true);
 assert.ok(realtime.streamRequests.includes('synchronize'));
 // An unsolicited next quote reaches the browser room without a polling request.
 const peer=realtime.streamPeers.at(-1),nextTime=Date.now();
 peer.send('42'+JSON.stringify(['synchronization',{index:100,data:[JSON.stringify({accountId:'fixture-account',instanceIndex:1,type:'prices',prices:[{symbol:'EURUSDm',bid:1.2,ask:1.21,time:new Date(nextTime).toISOString()}]})]}]));
 await until(()=>realtime.call('/api/snapshot?symbol=EURUSD'),r=>r.data.ticks.some(t=>t.time===nextTime&&t.bid===1.2));
 const quoteCount=(await realtime.call('/api/providers/metaapi/status')).data.quoteCount;
 peer.send('42'+JSON.stringify(['synchronization',{index:101,data:[JSON.stringify({accountId:'fixture-account',instanceIndex:1,type:'prices',prices:[{symbol:'EURUSDm',bid:1.2,ask:1.21,time:new Date(nextTime).toISOString()}]})]}]));
 await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal((await realtime.call('/api/providers/metaapi/status')).data.quoteCount,quoteCount,'Repeated upstream quotes must not be written again');
 peer.send('42'+JSON.stringify(['synchronization',{index:102,data:[JSON.stringify({accountId:'wrong-account',instanceIndex:1,type:'prices',prices:[{symbol:'EURUSDm',bid:9,ask:10,time:new Date().toISOString()}]})]}]));
 assert.ok(!(await realtime.call('/api/snapshot?symbol=EURUSD')).data.ticks.some(t=>t.bid===9));
 // A quote plus earlier ticks in the same packet must retain both chronologically.
 peer.send('42'+JSON.stringify(['synchronization',{index:103,data:[JSON.stringify({accountId:'fixture-account',instanceIndex:1,type:'prices',prices:[{symbol:'EURUSDm',bid:1.3,ask:1.31,time:new Date(nextTime+2).toISOString()}],ticks:[{symbol:'EURUSDm',bid:1.25,ask:1.26,time:new Date(nextTime+1).toISOString()}]})]}]));
 const batch=await until(()=>realtime.call('/api/snapshot?symbol=EURUSD'),r=>r.data.ticks.some(t=>t.bid===1.3));
 assert.ok(batch.data.ticks.some(t=>t.bid===1.25));
 peer.close(1000,'fixture reconnect');
 const recovered=await until(()=>realtime.call('/api/providers/metaapi/status'),r=>r.data.connected&&r.data.reconnects>=2);
 assert.equal(recovered.data.instanceIndex,0,'Closed backup socket fails over to primary instance');
 await realtime.call('/api/providers/metaapi/stop',{});assert.equal((await realtime.call('/api/providers/metaapi/status')).data.enabled,false);
 const empty=await runtime({configured:false});
 assert.equal((await empty.call('/api/providers/metaapi/start',{},false)).status,401);
 assert.equal((await empty.call('/api/providers/metaapi/start',{})).status,503);
 assert.equal((await empty.call('/api/providers/metaapi/status')).data.configured,false);assert.equal(empty.requests.length,0);
 const absent=await runtime({missingHonor:true});
 assert.equal((await absent.call('/api/providers/metaapi/start?source=honorpro',{})).status,503);
 assert.equal((await absent.call('/api/providers/metaapi/status?source=honorpro')).data.configured,false);
 assert.equal(absent.requests.length,0); // No fallback into the Exness account.
 // Migrate the previous per-tick table, retain each source independently, and
 // verify bounded histories survive actual DO eviction without 500-row pruning scans.
 const historyStore=await absent.mf.unsafeGetDurableObjectStorage('monitor-test','QuoteRoom',{name:'legacy-fixture'});
 const firstTime=Date.now()-10000;
 const legacyTick={source:'exness',symbol:'EURUSD',bid:1,ask:1.1,time:firstTime,received:firstTime,changedAt:firstTime,point:.00001,latencyMs:null,eventId:'legacy'};
 for(const source of ['exness','honorpro','retired'])await historyStore.exec('INSERT INTO ticks(source,payload) VALUES(?,?)',source,JSON.stringify({...legacyTick,source}));
 await absent.mf.unsafeEvictDurableObject('monitor-test','QuoteRoom',{name:'legacy-fixture'});
 const historyNs=await absent.mf.getDurableObjectNamespace('QUOTES');
 const history=()=>historyNs.get(historyNs.idFromName('legacy-fixture'));
 assert.equal((await(await history().fetch('https://room/')).json()).ticks.length,2);
 assert.equal((await historyStore.exec('SELECT count(*) as n FROM histories'))[0].n,3);
 assert.equal((await historyStore.exec('SELECT count(*) as n FROM ticks'))[0].n,0);
 const additions=Array.from({length:600},(_,i)=>({...legacyTick,time:firstTime+i+1,received:firstTime+i+1,eventId:'retained-'+i}));
 await history().fetch('https://room/',{method:'POST',body:JSON.stringify(additions)});
 await absent.mf.unsafeEvictDurableObject('monitor-test','QuoteRoom',{name:'legacy-fixture'});
 let persisted=(await(await history().fetch('https://room/')).json()).ticks;
 assert.equal(persisted.filter(t=>t.source==='exness').length,500);
 assert.equal(persisted.filter(t=>t.source==='honorpro').length,1);
 assert.ok(persisted.filter(t=>t.source==='exness').every(t=>t.changedAt===firstTime));
 await history().fetch('https://room/',{method:'POST',body:JSON.stringify([additions.at(-1),legacyTick])});
 assert.equal((await(await history().fetch('https://room/')).json()).ticks.length,501);
 assert.equal((await historyStore.exec('SELECT count(*) as n FROM histories'))[0].n,3);
 const dual=await runtime({multiAccount:true});
 for(const source of ['exness','honorpro'])await dual.call('/api/providers/metaapi/start?source='+source,{});
 await until(()=>dual.call('/api/contracts/status'),r=>r.data.jobs.length===2&&r.data.jobs.every(j=>j.status==='completed'));
 const dualConfig=await until(()=>dual.call('/api/config'),r=>r.data.instruments.length===20);
 assert.equal(new Set(dualConfig.data.instruments.map(i=>i.id)).size,20);
 const honorContracts=(await dual.call('/api/contracts?source=honorpro')).data;
 assert.equal(honorContracts.total,10);assert.ok(honorContracts.rows.every(r=>r.source==='honorpro'));
 const dualQuotes=await until(()=>dual.call('/api/snapshot?symbol=EURUSD'),r=>new Set(r.data.ticks.map(t=>t.source)).size===2);
 assert.equal(dualQuotes.data.ticks.find(t=>t.source==='exness').bid,1.08);
 assert.equal(dualQuotes.data.ticks.find(t=>t.source==='honorpro').bid,2.08);
 // A non-baseline comparison reads both native contracts into the same stream.
 const yen=dualConfig.data.comparisons.find(g=>g.code==='USDJPY');assert.ok(yen);
 assert.equal((await dual.call('/api/watch',{symbol:yen.id})).status,200);
 const yenQuotes=await until(()=>dual.call('/api/snapshot?symbol='+encodeURIComponent(yen.id)),r=>new Set(r.data.ticks.map(t=>t.source)).size===2);
 for(const tick of yenQuotes.data.ticks){assert.equal(tick.symbol,yen.id);assert.equal(tick.original.canonicalQuote,'JPY');assert.equal(tick.point,.001);assert.equal(tick.original.nativeSymbol,tick.source==='exness'?'USDJPYm':'USDJPY.s');}
 await dual.call('/api/watch',{symbol:'honorpro:TEST2'});
 const honorNative=await until(()=>dual.call('/api/snapshot?symbol=honorpro:TEST2'),r=>r.data.ticks.length>0);
 assert.ok(honorNative.data.ticks.every(t=>t.source==='honorpro'&&t.bid===2.08));
 await dual.call('/api/providers/metaapi/stop?source=honorpro',{});
 assert.equal((await dual.call('/api/providers/metaapi/status?source=exness')).data.enabled,true);
 assert.equal((await dual.call('/api/providers/metaapi/status?source=honorpro')).data.enabled,false);
 priceTime=Date.now();
 await until(()=>dual.call('/api/snapshot?symbol='+encodeURIComponent(yen.id)),r=>r.data.ticks.some(t=>t.source==='exness'&&t.time===priceTime));
 const yenStatus=await until(()=>dual.call('/api/quote-status?symbol='+encodeURIComponent(yen.id)),r=>r.data.members.some(m=>m.source==='honorpro'&&m.phase==='stopped'));
 assert.equal(yenStatus.data.phase,'partial');
 await dual.call('/api/providers/metaapi/stop?source=exness',{});
 const pending=await runtime({undeployed:true});await pending.call('/api/providers/metaapi/start',{});
 await until(()=>pending.call('/api/providers/metaapi/status'),r=>r.data.phase==='awaiting-deployment');
 assert.ok(!pending.requests.some(p=>p.includes('/symbols')||p.includes('/account-information')));
 // Explicit start bypasses the existing 30-second deployment retry alarm.
 const beforeRestart=pending.requests.length;
 await pending.call('/api/providers/metaapi/start',{});
 await until(async()=>pending.requests.length,n=>n>beforeRestart);
 await pending.call('/api/providers/metaapi/stop',{});
 const wrong=await runtime({wrongIdentity:true});
 await wrong.call('/api/providers/metaapi/start',{});
 const rejected=await until(()=>wrong.call('/api/providers/metaapi/status'),r=>r.data.phase==='error');
 assert.match(rejected.data.message,/身份不匹配/);assert.ok(!wrong.requests.some(p=>p.includes('/current-price')));
 await wrong.call('/api/providers/metaapi/stop',{});
 const good=await runtime();await good.call('/api/providers/metaapi/start',{});
 await until(()=>good.call('/api/providers/metaapi/status'),r=>r.data.phase==='connected');
 await until(()=>good.call('/api/contracts/status'),r=>r.data.jobs[0]?.status==='completed');
 let contracts=await good.call('/api/contracts?source=exness');assert.equal(contracts.data.total,10);
 const native=contracts.data.rows.find(r=>r.symbol==='EURUSDm');assert.equal(native.volumeMin,.01);assert.equal(native.point,.00001);assert.equal(native.raw.symbol,'EURUSDm');
 assert.equal(native.calculationMode,'SYMBOL_CALC_MODE_FOREX');assert.equal(native.swapRollover3Days,'WEDNESDAY');assert.equal(native.initialMargin,0);
 assert.deepEqual(native.swapRates,[0,1,1,3,1,1,0]);assert.deepEqual(native.tradeSessions,{MONDAY:[]});
 // Verify an already-persisted row without the new fields hydrates from raw.
 const legacyContract=Object.fromEntries(Object.entries(native).filter(([k])=>!['calculationMode','swapCalculationType','swapRates','quoteSessions','tradeSessions','swapRollover3Days','initialMargin','maintenanceMargin'].includes(k)));
 const legacyContractsStore=await good.mf.unsafeGetDurableObjectStorage('monitor-test','ContractStoreRoom',{name:'all'});
 await legacyContractsStore.exec('UPDATE contracts SET payload=? WHERE source=? AND symbol=?',JSON.stringify(legacyContract),'exness','EURUSDm');
 const hydrated=(await good.call('/api/contracts?source=exness&q=EURUSDm')).data.rows[0];
 assert.equal(hydrated.calculationMode,'SYMBOL_CALC_MODE_FOREX');assert.deepEqual(hydrated.swapRates,[0,1,1,3,1,1,0]);assert.equal(hydrated.initialMargin,0);
 const catalogStorage=await good.mf.unsafeGetDurableObjectStorage('monitor-test','ContractStoreRoom',{name:'all'});
 await catalogStorage.exec('UPDATE catalogs SET payload=? WHERE source=?',JSON.stringify({specifications:[]}), 'exness');
 const catalogNs=await good.mf.getDurableObjectNamespace('CONTRACTS');
 const migratedCatalog=await(await catalogNs.get(catalogNs.idFromName('all')).fetch('https://contracts/catalog?source=exness')).json();
 assert.equal(migratedCatalog.version,3);assert.equal(migratedCatalog.specifications.length,10);
 assert.equal(migratedCatalog.specifications.find(s=>s.symbol==='EURUSDm').contractSize,100000);
 const snapshot=await good.call('/api/snapshot?symbol=EURUSD');assert.equal(snapshot.data.ticks.length,1);assert.equal(snapshot.data.ticks[0].time,priceTime);assert.equal(snapshot.data.ticks[0].original.nativeSymbol,'EURUSDm');
 assert.equal((await good.call('/api/snapshot?symbol=BTCUSD')).data.ticks.length,0);
 const universe=await until(()=>good.call('/api/config'),r=>r.data.instruments.length===10);
 assert.ok(universe.data.symbols.includes('TEST2'));assert.equal(universe.data.instruments.find(i=>i.id==='TEST2').tradeModeLabel,'禁止交易');
 assert.equal((await good.call('/api/watch',{symbol:'NOT-IN-CATALOG'})).status,404);
 assert.equal((await good.call('/api/watch',{symbol:'TEST2'})).status,200);
 await until(()=>good.call('/api/snapshot?symbol=TEST2'),r=>r.data.ticks.length>0);
 const selected=(await good.call('/api/snapshot?symbol=TEST2')).data.ticks.at(-1);
 assert.equal(selected.original.nativeSymbol,'TEST2');assert.equal(selected.symbol,'TEST2');assert.equal(selected.original.canonicalQuote,'USD');
 await good.call('/api/watch',{symbol:'TEST3'});
 await until(()=>good.call('/api/quote-status?symbol=TEST3'),r=>r.data.phase==='error');
 assert.equal((await good.call('/api/snapshot?symbol=TEST3')).data.ticks.length,0);
 // Hold a contract API response: an independent alarm must still publish new quotes.
 holdSpec=true;transientSpec=true;
 await good.call('/api/contracts/sync',{sources:['exness'],symbols:[]});
 await until(async()=>blockedSpecStarted,r=>r);
 priceTime=Date.now();
 await until(()=>good.call('/api/snapshot?symbol=EURUSD'),r=>r.data.ticks.some(t=>t.time===priceTime));
 assert.equal((await good.call('/api/contracts/status')).data.jobs[0].status,'running');
 holdSpec=false;releaseSpec();
 await until(()=>good.call('/api/providers/metaapi/status'),r=>Boolean(r.data.syncError));
 assert.equal((await good.call('/api/contracts/status')).data.jobs[0].status,'running');
 await until(()=>good.call('/api/contracts/status'),r=>r.data.jobs[0].status==='completed');
 const store=await good.mf.getDurableObjectNamespace('CONTRACTS'),stub=store.get(store.idFromName('all'));
 async function internal(route,body){return stub.fetch('https://contracts'+route,{method:'POST',body:JSON.stringify(body)});}
 const old=(await good.call('/api/contracts/sync',{sources:['exness'],symbols:[]})).data;
 const claimed=await (await internal('/claim',{source:'exness',id:old.id})).json();
 const stale={source:'exness',id:old.id,lease:claimed.job.lease,total:1,contracts:[{symbol:'SHOULD-NOT-APPEAR'}]};
 assert.equal((await internal('/commit',{...stale,lease:'wrong'})).status,409);
 await good.call('/api/contracts/sync',{sources:['exness'],symbols:[]});
 assert.equal((await internal('/commit',stale)).status,409);
 assert.equal((await good.call('/api/contracts?source=exness')).data.total,10);
 // Failed catalog refresh must retain the complete previous snapshot and keep quotes flowing.
 failSpec=true;priceTime=Date.now();
 await until(()=>good.call('/api/contracts/status'),r=>r.data.jobs[0]?.status==='failed');
 assert.equal((await good.call('/api/contracts?source=exness')).data.total,10);
 await until(()=>good.call('/api/snapshot?symbol=EURUSD'),r=>r.data.ticks.some(t=>t.time===priceTime));
 const status=(await good.call('/api/providers/metaapi/status')).data;
 assert.ok(status.syncError);assert.ok(!JSON.stringify(status).includes('fixture-token'));assert.ok(!JSON.stringify(status).includes('private upstream'));
 await good.call('/api/providers/metaapi/stop',{});const count=good.requests.length;
 await good.call('/api/config');await new Promise(resolve=>setTimeout(resolve,1500));
 assert.equal((await good.call('/api/providers/metaapi/status')).data.phase,'stopped');assert.equal(good.requests.length,count);
 // Import a multi-megabyte broker catalog in bounded batches. Partial snapshots
 // never become visible, and every new broker streams through its own account.
 failSpec=false;
 const added=await runtime({newBrokers:true,streaming:true});
 assert.equal((await added.call('/api/providers/metaapi/import?source=lex',{operation:'begin',total:1},false)).status,401);
 const common={...fixtures[0],symbol:'EURUSD',path:'Forex\\EURUSD'};
 await added.call('/api/contracts/ingest',{source:'exness',contracts:[{...common,symbol:'EURUSDm',raw:{...common,symbol:'EURUSDm'},currencyBase:'EUR',currencyProfit:'USD'}]});
 for(const source of ['vantage','xm','easymarkets','lex']){
  const specs=source==='lex'?[common,...Array.from({length:3999},(_,i)=>({...common,symbol:'LEX'+i,description:'Large catalog fixture '+'.'.repeat(700)}))]:[common];
  const route='/api/providers/metaapi/import?source='+source;
  const begun=await added.call(route,{operation:'begin',total:specs.length});assert.equal(begun.status,200);
  const id=begun.data.id;
  assert.equal((await added.call(route,{operation:'complete',id})).status,409);
  for(let offset=0;offset<specs.length;offset+=500){
   const batch=await added.call(route,{operation:'batch',id,offset,specifications:specs.slice(offset,offset+500)});assert.equal(batch.status,200);
   assert.equal((await added.call('/api/contracts?source='+source)).data.total,0,'Uncommitted snapshot must not be published');
  }
  assert.equal((await added.call(route,{operation:'complete',id})).data.accepted,specs.length);
  assert.equal((await added.call('/api/contracts?source='+source)).data.total,specs.length);
  await added.call('/api/providers/metaapi/start?source='+source,{});
 }
 const expanded=(await added.call('/api/config')).data;
 assert.equal(expanded.instruments.filter(i=>i.source==='lex').length,4000);
 const exported=(await added.call('/api/contracts?source=lex&limit=20000')).data;assert.equal(exported.rows.length,4000);assert.equal(exported.total,4000);assert.equal(new Set(exported.rows.map(r=>r.symbol)).size,4000);
 assert.equal(expanded.comparisons.find(g=>g.code==='EURUSD').members.length,5);
 const newStore=await added.mf.unsafeGetDurableObjectStorage('monitor-test','ContractStoreRoom',{name:'all'});
 assert.ok((await newStore.exec('SELECT count(*) as n FROM catalog_pages WHERE source=?','lex'))[0].n>1);
 await added.call('/api/watch',{symbol:'EURUSD'});
 await until(()=>added.call('/api/snapshot?symbol=EURUSD'),r=>['vantage','xm','lex','easymarkets'].every(source=>r.data.ticks.some(t=>t.source===source&&t.original.transport==='MetaApi WebSocket')));
 // A replacement import can finish while an older REST sync is in flight.
 holdSpec=true;blockedSpecStarted=false;
 await added.call('/api/contracts/sync',{sources:['lex'],symbols:[]});
 await until(async()=>blockedSpecStarted,r=>r);
 const replacementRoute='/api/providers/metaapi/import?source=lex';
 const replacement=(await added.call(replacementRoute,{operation:'begin',total:1})).data;
 await added.call(replacementRoute,{operation:'batch',id:replacement.id,offset:0,specifications:[common]});
 assert.equal((await added.call(replacementRoute,{operation:'complete',id:replacement.id})).data.accepted,1);
 holdSpec=false;releaseSpec();
 await new Promise(resolve=>setTimeout(resolve,200));
 assert.equal((await added.call('/api/contracts?source=lex')).data.total,1);
 assert.ok(!(await added.call('/api/providers/metaapi/status?source=lex')).data.syncError);
 for(const source of ['vantage','xm','lex','easymarkets']){
  assert.equal((await added.call('/api/providers/metaapi/status?source='+source)).data.configured,true);
  await added.call('/api/providers/metaapi/stop?source='+source,{});
 }
 console.log('PASS: isolated MetaApi alarms, identity rejection, quote/catalog normalization, atomic lease commit, failed-sync isolation, stop/ensure and secret redaction (fixtures only)');
}finally{
 releaseSpec?.();
 await Promise.allSettled(instances.map(mf=>mf.dispose()));await rm(directory,{recursive:true,force:true});
}
