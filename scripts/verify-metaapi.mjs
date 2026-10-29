// Read-only reconciliation using real MetaApi responses and stored Worker data.
// Credentials and account financial data are never included in evidence.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {MetaApiClient} from '../src/providers/metaapi-client.ts';
const base=new URL(process.argv[2]??'http://127.0.0.1:8787');
const secret=JSON.parse(await readFile(new URL('../.private/metaapi-secrets.json',import.meta.url),'utf8'));
const client=new MetaApiClient(secret.METAAPI_TOKEN,secret.METAAPI_ACCOUNT_ID,secret.METAAPI_REGION,secret.METAAPI_DOMAIN);
const output=new URL('../evidence/',import.meta.url);
const identity=await client.accountInformation();
assert.equal(String(identity.login),secret.METAAPI_EXPECTED_LOGIN);assert.equal(identity.server,secret.METAAPI_EXPECTED_SERVER);
async function local(path){const r=await fetch(new URL(path,base),{signal:AbortSignal.timeout(10000)});assert.ok(r.ok,`Monitor HTTP ${r.status}`);return r.json();}
const nativeSymbols=await client.symbols();
const published=await local('/api/contracts?source=exness&limit=20000');
assert.deepEqual(published.rows.map(r=>r.symbol).sort(),nativeSymbols.slice().sort(),'Published catalog must include every current native symbol');
// This mapping is intentionally independent of the production normalizer.
const mapping={name:'description',category:'path',contractSize:'contractSize',currencyBase:'baseCurrency',currencyProfit:'profitCurrency',currencyMargin:'marginCurrency',digits:'digits',volumeMin:'minVolume',volumeMax:'maxVolume',volumeStep:'volumeStep',stopsLevel:'stopsLevel',freezeLevel:'freezeLevel',swapLong:'swapLong',swapShort:'swapShort'};
const comparisons=[],missing=[];
for(const row of published.rows){
 assert.equal(row.source,'exness');assert.equal(row.raw.symbol,row.symbol);
 for(const [field,native] of Object.entries(mapping)){
  const expected=row.raw[native]??null,actual=row[field]??null;
  assert.deepEqual(actual,expected,`${row.symbol}.${field}`);
  comparisons.push({symbol:row.symbol,field,expected,actual,status:expected===null?'unavailable':'match'});
  if(expected===null)missing.push({symbol:row.symbol,field});
 }
 const expected=10**-row.raw.digits;
 assert.equal(row.point,expected,`${row.symbol}.point`);
 if(row.raw.point!=null)assert.ok(Math.abs(row.raw.point-expected)<Math.max(1e-15,expected*1e-10),`${row.symbol} native point/digits`);
 comparisons.push({symbol:row.symbol,field:'point',expected,actual:row.point,status:'match'});
}
const selected={BTCUSD:'BTCUSDm',ETHUSD:'ETHUSDm',XAUUSD:'XAUUSDm',EURUSD:'EURUSDm'};
const sourceSamples=[];
for(const [canonical,native] of Object.entries(selected)){
 const direct=await client.specification(native),stored=published.rows.find(r=>r.symbol===native);
 assert.ok(stored);
 for(const nativeField of Object.values(mapping))assert.deepEqual(stored.raw[nativeField]??null,direct[nativeField]??null,`${native}: independent source check ${nativeField}`);
 sourceSamples.push({canonical,native,specification:direct});
}
const quotes=[];
for(const [canonical,native] of Object.entries(selected)){
 const {ticks}=await local('/api/snapshot?symbol='+canonical),samples=ticks.filter(t=>t.source==='exness').slice(-10);
 assert.ok(samples.length>=2,`${canonical}: need multiple real quotes`);
 const spec=published.rows.find(r=>r.symbol===native);
 for(const tick of samples){
  assert.equal(tick.original.nativeSymbol,native);assert.equal(tick.symbol,canonical);assert.equal(tick.bid,tick.original.bid);assert.equal(tick.ask,tick.original.ask);
  assert.equal(tick.time,tick.original.time);assert.equal(tick.point,spec.point);assert.equal(tick.original.nativeQuote,'USD');assert.equal(tick.original.canonicalQuote,'USD');
  assert.ok(tick.ask>=tick.bid);assert.ok(tick.changedAt<=tick.time);
  quotes.push(tick);
 }
 const latest=samples.at(-1),now=Date.now();assert.ok(now-latest.time<10000,`${canonical}: latest quote must be fresh`);assert.ok(latest.time<=now+2000,`${canonical}: source clock must not be ahead`);
}
const usdt=await local('/api/snapshot?symbol=BTCUSDT');assert.equal(usdt.ticks.some(t=>t.source==='exness'),false);
const report={verifiedAt:new Date().toISOString(),monitorUrl:base.origin,source:'exness',realSample:true,terminalIdentityVerified:true,catalog:{nativeCount:nativeSymbols.length,publishedCount:published.total,membershipVerified:true},fields:{comparisons:comparisons.length,mismatches:0,providedFieldsVerified:true,unavailable:missing.length,missing},directSourceSpecificationsVerified:sourceSamples.length,quoteSamplesVerified:quotes.length,usdUsdtSeparated:true,verified:missing.length===0};
await writeFile(new URL('exness-live-contracts.json',output),JSON.stringify({source:'exness',realSample:true,rows:published.rows},null,2)+'\n');
await writeFile(new URL('exness-native-samples.json',output),JSON.stringify({realSample:true,samples:sourceSamples},null,2)+'\n');
await writeFile(new URL('exness-contract-reconciliation.json',output),JSON.stringify({report,comparisons},null,2)+'\n');
await writeFile(new URL('exness-live-quotes.json',output),JSON.stringify({realSample:true,quotes},null,2)+'\n');
await writeFile(new URL('exness-live-reconciliation.json',output),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,fields:{...report.fields,missing:undefined}},null,2));
if(!report.verified)process.exitCode=1;
