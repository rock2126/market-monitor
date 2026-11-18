// Isolated workerd verification with fixtures only. Never uses real credentials.
import assert from 'node:assert/strict';
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const directory=await mkdtemp(path.join(tmpdir(),'monitor-portal-test-'));
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--outdir',directory],{stdio:'pipe'});
let mismatch=false,disabled=false,billingFailed=false;const requests=[];
const runtimeOptions={...convertV4MiniflareOptions({name:'portal-test',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'worker.js'),compatibilityDate:'2026-10-01',
 durableObjects:{CONTRACTS:{className:'ContractStoreRoom',useSQLite:true}},
 bindings:{PORTAL_ACCESS_TOKEN:'fixture-portal-secret',INGEST_TOKEN:'fixture-admin',METAAPI_TOKEN:'fixture-upstream-secret',METAAPI_ACCOUNTS_JSON:JSON.stringify({honorpro:{accountId:'fixture-account',region:'london',apiDomain:'agiliumtrade.ai',login:'123',server:'Fixture'}}),SOURCES:JSON.stringify([{id:'honorpro',name:'HonorPro MT5',metaApi:true},{id:'lexapp',name:'Lex App ws'}]),SYMBOLS:'XAUUSD'},
 serviceBindings:{ASSETS:()=>new Response('fixture')},
 outboundService:async request=>{
  const u=new URL(request.url);requests.push({url:u,method:request.method});
  assert.equal(request.method,'GET','Portal must only read upstream APIs');assert.equal(request.headers.get('auth-token'),'fixture-upstream-secret');
  assert.ok(u.hostname.endsWith('.agiliumtrade.ai'));assert.ok(!u.search.includes('fixture-upstream-secret'));
  if(u.pathname.endsWith('/account-information'))return Response.json({login:mismatch?'wrong':'123',server:'Fixture',balance:10,equity:11,currency:'JPY',password:'sensitive-ignored'});
  if(u.hostname==='mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai')return Response.json({state:'DEPLOYED',connectionStatus:'CONNECTED',password:'private',accessToken:'do-not-return',metastatsApiEnabled:!disabled});
  if(u.pathname.endsWith('/metrics'))return disabled?Response.json({message:'Enable metastats API. secret upstream account info'}, {status:403}):Response.json({metrics:{balance:10,equity:11,profit:1,trades:2,dailyGrowth:[{date:'2026-01-01',balance:10}]}});
  if(u.pathname.includes('/historical-trades/'))return Response.json({trades:[{symbol:'XAUUSDm',openTime:'2026-01-01 10:00:00.000',profit:1}]});
  if(u.pathname.endsWith('/open-trades'))return Response.json({openTrades:[]});
  if(u.pathname.endsWith('/ticks'))return Response.json(Array.from({length:3},(_,i)=>({symbol:'XAUUSDm',time:'2026-01-01T00:00:00.000Z',brokerTime:'2026-01-01 02:00:00.000',bid:100+i,ask:101+i})));
  if(u.pathname.endsWith('/candles'))return Response.json([{symbol:'XAUUSDm',time:'2026-01-01T00:01:00.000Z',open:1,high:2,low:1,close:2},{symbol:'XAUUSDm',time:'2026-01-01T00:00:00.000Z',open:1,high:2,low:1,close:2}]);
  if(u.pathname.endsWith('/balance'))return Response.json({amount:3,trialAmount:0,totalAvailableAmount:3,password:'no'});
  if(u.pathname.endsWith('/billing-statuses'))return Response.json([{planId:'fixture',amountPastDue:0,team:{name:'Fixture Team',userIds:['no']},paymentMethods:[{cardNumber:'no'}]}]);
  if(u.pathname.endsWith('/bills/pending'))return new Response('private missing bill',{status:404});
  if(u.pathname.endsWith('/bills'))return billingFailed?new Response('private billing error',{status:503}):Response.json({count:1,bills:[{_id:'fixture-bill',cost:2,status:'successful',team:{name:'Fixture Team',userIds:['no']},details:[{description:'terminal',rate:1,volume:2,unit:'HOUR',secret:'no'}]}]});
  if(u.pathname.endsWith('/bills/fixture-bill'))return Response.json({_id:'fixture-bill',cost:2,details:[]});
  throw Error('Unexpected upstream fixture route');
 }
}),unsafeInspectDurableObjects:true};
const mf=new Miniflare(runtimeOptions);
let cookie='';
async function call(route,{method='GET',body,auth=true,headers={}}={}){
 const r=await mf.dispatchFetch('https://monitor.test/api/portal'+route,{method,headers:{...auth?{Cookie:cookie}:{},...method==='POST'?{Origin:'https://monitor.test','Content-Type':'application/json'}:{},...headers},...body===undefined?{}:{body:JSON.stringify(body)}});
 const data=await r.json();return {r,status:r.status,data};
}
try{
 assert.equal((await call('/accounts')).status,401);assert.equal(requests.length,0);
 assert.equal((await call('/session',{method:'POST',body:{token:'wrong'}})).status,401);
 assert.equal((await call('/session',{method:'POST',body:{token:'fixture-portal-secret'},headers:{Origin:'https://evil.test'}})).status,403);
 const login=await call('/session',{method:'POST',body:{token:'fixture-portal-secret'}});assert.equal(login.status,200);assert.match(login.r.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);cookie=login.r.headers.get('set-cookie').split(';')[0];
 assert.equal((await call('/session')).data.authenticated,true);
 assert.equal((await call('/sources')).data.sources.length,1,'App source is not an MT5 trading account');
 assert.equal((await call('/symbols?source=exness')).status,400);
 assert.equal((await call('/metrics?source=easymarkets')).status,400);
 const store=await mf.getDurableObjectNamespace('CONTRACTS'),stub=store.get(store.idFromName('all'));
 await stub.fetch('https://contracts/replace',{method:'POST',body:JSON.stringify({source:'honorpro',contracts:[{source:'honorpro',symbol:'XAUUSDm',name:'Gold',digits:3,point:.001}]})});
 const symbols=await call('/symbols?source=honorpro&q=XAU');assert.equal(symbols.data.total,1);assert.equal(symbols.data.rows[0].symbol,'XAUUSDm');assert.ok(!('raw' in symbols.data.rows[0]));
 const accounts=await call('/accounts');assert.equal(accounts.status,200);assert.equal(accounts.data.accounts[0].ok,true,JSON.stringify(accounts.data));assert.equal(accounts.data.accounts[0].data.information.currency,'JPY');assert.ok(!JSON.stringify(accounts.data).includes('password'));assert.ok(!JSON.stringify(accounts.data).includes('accessToken'));
 assert.equal((await call('/accounts?source=lexapp')).status,400);
 const count=requests.length;assert.equal((await call('/metrics?source=other')).status,400);assert.equal(requests.length,count);
 assert.equal((await call('/metrics?source=honorpro',{method:'POST',body:{}})).status,405);
 const metrics=await call('/metrics?source=honorpro&includeOpen=true');assert.equal(metrics.data.currency,'JPY');assert.equal(metrics.data.metrics.trades,2);assert.equal(requests.at(-1).url.searchParams.get('includeOpenPositions'),'true');
 disabled=true;const denied=await call('/metrics?source=honorpro');assert.equal(denied.data.code,'FEATURE_DISABLED');assert.ok(!JSON.stringify(denied.data).includes('secret upstream'));disabled=false;
 mismatch=true;const before=requests.length;const wrong=await call('/metrics?source=honorpro');assert.equal(wrong.status,409);assert.equal(requests.length,before+1,'Identity failure must prevent financial reads');mismatch=false;
 assert.equal((await call('/history?source=honorpro&symbol=unknown')).status,400);
 assert.equal((await call('/history?source=honorpro&symbol=XAUUSDm&startTime=2026-01-01%2000:00')).status,400);
 const ticks=await call('/history?source=honorpro&symbol=XAUUSDm&kind=ticks&limit=3&startTime=2026-01-01T00%3A00%3A00.000Z&offset=2');assert.equal(ticks.status,200);assert.equal(ticks.data.next.offset,5);assert.equal(ticks.data.rows[0].time,'2026-01-01T00:00:00.000Z');assert.ok(requests.at(-1).url.hostname.startsWith('mt-market-data-client-api-v1.london.'));
 const candles=await call('/history?source=honorpro&symbol=XAUUSDm&kind=candles&limit=2');assert.equal(candles.data.next.startTime,'2025-12-31T23:59:59.999Z');
 assert.equal((await call('/history?source=honorpro&symbol=XAUUSDm&kind=candles&limit=1001')).status,400);
 const trade=await call('/trades?source=honorpro&start=2026-01-01%2000:00:00.000&end=2026-01-02%2000:00:00.000');assert.equal(trade.status,200);assert.ok(decodeURIComponent(requests.at(-1).url.pathname).includes('2026-01-01 00:00:00.000'));
 const bills=await call('/billing');assert.equal(bills.data.balance.data.amount,3);assert.equal(bills.data.pending.upstreamStatus,404);assert.equal(bills.data.bills.data.count,1);assert.ok(!JSON.stringify(bills.data).includes('paymentMethods'));assert.ok(!JSON.stringify(bills.data).includes('userIds'));assert.ok(!JSON.stringify(bills.data).includes('private'));
 billingFailed=true;const partial=await call('/billing');assert.equal(partial.data.balance.ok,true);assert.equal(partial.data.bills.ok,false);assert.equal(partial.data.bills.upstreamStatus,503);
 const tampered=cookie.slice(0,-1)+'x';assert.equal((await call('/accounts',{headers:{Cookie:tampered}})).status,401);
 assert.equal((await call('/accounts',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
 const logout=await call('/session',{method:'DELETE'});assert.match(logout.r.headers.get('set-cookie'),/Max-Age=0/);
 assert.equal((await call('/accounts',{auth:false})).status,401);
 await mf.setOptions({...runtimeOptions,workers:runtimeOptions.workers.map(worker=>({...worker,config:{...worker.config,env:{...worker.config.env,PORTAL_PUBLIC_READ:{type:'text',value:'true'}}}}))});
 assert.equal((await call('/accounts',{auth:false})).status,200,'Explicit public-read mode must open data without a passphrase');assert.equal((await call('/session',{auth:false})).data.publicRead,true);
 console.log('PASS: public read mode and protected portal sessions, CSRF, identity, read-only allowlist, currency, native history cursors, broker trade time, partial billing, secret/payment-data redaction');
}finally{await mf.dispose();await rm(directory,{recursive:true,force:true});}
