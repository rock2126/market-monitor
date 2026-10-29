// Real, read-only verification. Evidence excludes account identity and financial data.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {MetaApiClient} from '../src/providers/metaapi-client.ts';
const source=process.argv[2],base=new URL(process.argv[3]??'https://market-monitor.chenwei1996.com');
if(!['exness','honorpro','vantage','xm','lex','easymarkets'].includes(source))throw Error('Usage: node scripts/verify-metaapi-source.mjs SOURCE [URL]');
const values=JSON.parse(await readFile(new URL('../.private/metaapi-secrets.json',import.meta.url),'utf8'));
const account=JSON.parse(values.METAAPI_ACCOUNTS_JSON)[source];
if(!account?.accountId)throw Error('Missing source account configuration');
const client=new MetaApiClient(values.METAAPI_TOKEN,account.accountId,account.region,account.apiDomain);
const report={source,url:base.origin,checkedAt:new Date().toISOString(),realSample:true,identityVerified:false};
const output=new URL(`../evidence/${source}-hosted-verification.json`,import.meta.url);
async function save(){report.checkedAt=new Date().toISOString();await writeFile(output,JSON.stringify(report,null,2)+'\n');}
async function get(route){const r=await fetch(new URL(route,base),{signal:AbortSignal.timeout(20000)});assert.ok(r.ok,`Monitor HTTP ${r.status}`);return r.json();}
try{
 const state=await client.account();report.deployment={state:state.state,connectionStatus:state.connectionStatus};
 const identity=await client.accountInformation();
 assert.equal(String(identity.login),account.login);assert.equal(identity.server,account.server);report.identityVerified=true;
 const symbols=await client.symbols();
 const published=await get('/api/contracts?'+new URLSearchParams({source,limit:'20000'}));
 assert.deepEqual(published.rows.map(r=>r.symbol).sort(),symbols.slice().sort());
 const fields={name:'description',category:'path',contractSize:'contractSize',currencyBase:'baseCurrency',currencyProfit:'profitCurrency',currencyMargin:'marginCurrency',digits:'digits',volumeMin:'minVolume',volumeMax:'maxVolume',volumeStep:'volumeStep',stopsLevel:'stopsLevel',freezeLevel:'freezeLevel',swapLong:'swapLong',swapShort:'swapShort'};
 let compared=0,unavailable=0;
 for(const row of published.rows){
  assert.equal(row.source,source);assert.equal(row.symbol,row.raw.symbol);
  for(const [field,native] of Object.entries(fields)){
   assert.deepEqual(row[field]??null,row.raw[native]??null,`${row.symbol}.${field}`);compared++;if(row.raw[native]==null)unavailable++;
  }
  assert.equal(row.point,10**-row.raw.digits);compared++;
 }
 const config=await get('/api/config'),instruments=config.instruments.filter(i=>i.source===source);
 assert.equal(instruments.length,symbols.length);assert.equal(new Set(instruments.map(i=>i.nativeSymbol)).size,symbols.length);
 report.catalog={native:symbols.length,published:published.total,selectable:instruments.length,fieldsCompared:compared,mismatches:0,unavailable};
 report.quotes=[];
 const statePublic=await get('/api/providers/metaapi/status?source='+source);
 const selected=Object.entries(statePublic.symbols??{});
 if(!selected.length)for(const code of ['XAUUSD','EURUSD','USDJPY']){const group=config.comparisons.find(g=>g.code===code),member=group?.members.find(m=>m.source===source);if(member)selected.push([group.id,member.nativeSymbol]);}
 for(const [canonical,native] of selected){
  await fetch(new URL('/api/watch',base),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol:canonical}),signal:AbortSignal.timeout(20000)});
  const direct=await client.specification(native),stored=published.rows.find(r=>r.symbol===native);
  for(const nativeField of Object.values(fields))assert.deepEqual(stored.raw[nativeField]??null,direct[nativeField]??null,`${native}.${nativeField}`);
  let snapshot,ticks=[];const deadline=Date.now()+45000;
  do{snapshot=await get('/api/snapshot?symbol='+encodeURIComponent(canonical));ticks=snapshot.ticks.filter(t=>t.source===source).slice(-5);if(ticks.length&&Date.now()-ticks.at(-1).time<10000)break;await new Promise(resolve=>setTimeout(resolve,1000));}while(Date.now()<deadline);
  assert.ok(ticks.length,`${canonical}: no real samples`);
  for(const tick of ticks){
   assert.equal(tick.original.nativeSymbol,native);assert.equal(tick.bid,tick.original.bid);assert.equal(tick.ask,tick.original.ask);assert.equal(tick.time,tick.original.time);
   assert.equal(tick.original.nativeQuote,direct.profitCurrency);assert.equal(tick.original.canonicalQuote,direct.profitCurrency);assert.equal(tick.point,10**-direct.digits);
  }
  const tick=ticks.at(-1),ageMs=Date.now()-tick.time;
  assert.ok(ageMs>=-2000,'Source clock ahead');
  report.quotes.push({symbol:canonical,nativeSymbol:native,source,quoteCurrency:direct.profitCurrency,bid:tick.bid,ask:tick.ask,time:tick.time,ageMs,fresh:ageMs<=10000,samplesVerified:ticks.length});
 }
 assert.ok(report.quotes.some(q=>q.fresh),'No fresh real quotes');
 report.liveQuotesVerified=true;await save();console.log(JSON.stringify(report,null,2));
}catch(error){report.error=error.message;await save();console.error(error.message);process.exitCode=1;}
