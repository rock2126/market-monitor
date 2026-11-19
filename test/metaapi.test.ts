import {test} from 'node:test';
import assert from 'node:assert/strict';
import {metaApiMappings,exnessInstrumentCatalog,metaApiConnectionState,normalizeMetaApiContract,normalizeMetaApiPrice,resolveMetaApiSymbols} from '../src/providers/metaapi-model.ts';
import {deploymentFailure,provisioningRetry} from '../scripts/metaapi-provisioning.mjs';
import {MetaApiClient,MetaApiError,METAAPI_PROVISIONING_URL} from '../src/providers/metaapi-client.ts';
import {parseTick} from '../src/model.ts';
// Protocol fixtures, not captured account data.
const spec={symbol:'EURUSDm',digits:5,tickSize:0.0001,contractSize:100000,baseCurrency:'EUR',profitCurrency:'USD',marginCurrency:'EUR',minVolume:.01,maxVolume:200,volumeStep:.01,swapLong:-3.75,swapShort:1.25,tradeMode:'SYMBOL_TRADE_MODE_FULL',priceCalculationMode:'SYMBOL_CALC_MODE_FOREX',swapMode:'SYMBOL_SWAP_MODE_POINTS',swapRates:[1,1,3,1,1],quoteSessions:{'MONDAY':[{from:'00:00:00',to:'23:59:59'}]},tradeSessions:{'MONDAY':[{from:'00:00:00',to:'23:59:59'}]},executionMode:'SYMBOL_TRADE_EXECUTION_MARKET',fillingModes:['ORDER_FILLING_FOK'],initialMargin:100,maintenanceMargin:80,swapRollover3Days:'WEDNESDAY',pipSize:0.0001};
test('undeployed hosted terminals have an actionable state and deployment failures redact upstream details',()=>{
 assert.equal(metaApiConnectionState({state:'UNDEPLOYED'}).phase,'awaiting-deployment');
 assert.equal(metaApiConnectionState({state:'DEPLOY_FAILED'}).phase,'error');
 assert.equal(metaApiConnectionState({state:'DEPLOYING'}).phase,'connecting');
 assert.equal(metaApiConnectionState({state:'DEPLOYED',connectionStatus:'DISCONNECTED'}).phase,'connecting');
 assert.match(metaApiConnectionState({state:'DEPLOYED',connectionStatus:'DISCONNECTED'}).message,/尚未连接 MetaApi/);
 assert.match(metaApiConnectionState({state:'DEPLOYED',connectionStatus:'DISCONNECTED_FROM_BROKER'}).message,/等待连接券商/);
 assert.equal(metaApiConnectionState({state:'DEPLOYED',connectionStatus:'CONNECTED'}).phase,'connected');
 const error=deploymentFailure(403,JSON.stringify({message:'To allow trading account deployment please top up your account. (private-user-reference)'}));
 assert.equal(error.code,'METAAPI_BALANCE_REQUIRED');assert.ok(!error.message.includes('private-user-reference'));
 assert.equal(deploymentFailure(403,'{"message":"private upstream details"}').code,'METAAPI_REQUEST_FAILED');
 assert.equal(deploymentFailure(400,JSON.stringify({message:'private account reference',details:'E_SERVER_TIMEZONE'})).code,'METAAPI_SERVER_PROFILE_REQUIRED');
 assert.ok(!deploymentFailure(500,'private account info').message.includes('private'));
 for(const [detail,code] of [['E_AUTH','METAAPI_BROKER_AUTH_FAILED'],['E_SRV_NOT_FOUND','METAAPI_SERVER_NOT_FOUND'],['E_RESOURCE_SLOTS','METAAPI_RESOURCE_SLOTS_REQUIRED']]){
  for(const details of [detail,{code:detail}]){const failure=deploymentFailure(400,JSON.stringify({message:'private login/password',details}));assert.equal(failure.code,code);assert.ok(!failure.message.includes('private login/password'));}
 }
});
test('broker validation cooldown and pending creation preserve the upstream retry window without private details',()=>{
 const now=Date.parse('2026-11-19T07:00:00Z'),retryAt='2026-11-19T08:21:36.476Z';
 const body=JSON.stringify({message:'Validation for trading account private-login has been rejected too many times recently',metadata:{recommendedRetryTime:retryAt}});
 const failure=deploymentFailure(429,body);assert.equal(failure.code,'METAAPI_VALIDATION_COOLDOWN');assert.ok(!failure.message.includes('private-login'));
 assert.deepEqual(provisioningRetry(429,body,now),{kind:'validation-cooldown',retryAt});
 assert.deepEqual(provisioningRetry(202,body,now),{kind:'pending',retryAt});
 assert.equal(provisioningRetry(429,JSON.stringify({message:'Validation has been rejected too many times',metadata:{recommendedRetryTime:'invalid'}}),now).retryAt,'2026-11-19T08:00:00.000Z');
 assert.equal(provisioningRetry(202,'invalid-json',now).retryAt,'2026-11-19T07:01:00.000Z');
 assert.equal(provisioningRetry(204,body,now),undefined);
});
test('MetaApi specifications preserve lots, swaps and raw fields; point follows digits, not tickSize',()=>{
 const contract=normalizeMetaApiContract(spec);
 assert.equal(contract.point,.00001);assert.equal(contract.volumeMin,.01);assert.equal(contract.volumeMax,200);
 assert.equal(contract.contractSize,100000);assert.equal(contract.currencyProfit,'USD');assert.equal(contract.currencyMargin,'EUR');
 assert.equal(contract.swapLong,-3.75);assert.equal(contract.swapShort,1.25);assert.equal(contract.raw.tradeMode,'SYMBOL_TRADE_MODE_FULL');
 assert.equal(contract.calculationMode,'SYMBOL_CALC_MODE_FOREX');assert.equal(contract.swapCalculationType,'SYMBOL_SWAP_MODE_POINTS');
 assert.deepEqual(contract.swapRates,[1,1,3,1,1]);assert.deepEqual(contract.quoteSessions,spec.quoteSessions);assert.deepEqual(contract.tradeSessions,spec.tradeSessions);
 assert.deepEqual(contract.fillingModes,['ORDER_FILLING_FOK']);assert.equal(contract.executionMode,'SYMBOL_TRADE_EXECUTION_MARKET');assert.equal(contract.swapRollover3Days,'WEDNESDAY');
 assert.equal(normalizeMetaApiContract({...spec,minVolume:0,maxVolume:0,volumeStep:0}).volumeMin,0);
});
test('MetaApi specifications reject invalid numeric properties and inconsistent volume ranges',()=>{
 for(const patch of [{digits:NaN},{digits:13},{contractSize:Infinity},{minVolume:-1},{maxVolume:0},{swapLong:'NaN'},{baseCurrency:4},{symbol:''}])assert.throws(()=>normalizeMetaApiContract({...spec,...patch} as typeof spec));
});
test('Exness suffix matching requires actual base and profit currencies and never creates a USDT quote',()=>{
 const resolved=resolveMetaApiSymbols([spec,{...spec,symbol:'BTCUSD',baseCurrency:'BTC',profitCurrency:'USDT'},{...spec,symbol:'BTCUSDc',baseCurrency:'BTC'}]);
 assert.equal(resolved.EURUSD.symbol,'EURUSDm');assert.equal(resolved.BTCUSD.symbol,'BTCUSDc');assert.equal(resolved.BTCUSDT,undefined);
 assert.deepEqual(resolveMetaApiSymbols([{...spec,baseCurrency:'XXX'}]),{});
});
test('MetaApi quote time uses UTC, preserves brokerTime, and survives Worker validation',()=>{
 const now=Date.now(),price={symbol:spec.symbol,time:new Date(now-300).toISOString(),brokerTime:'2026-10-28 13:00:00.000',bid:1.08345,ask:1.08355};
 const tick=normalizeMetaApiPrice(price,spec,'EURUSD',now);
 assert.equal(tick.time,now-300);assert.equal(tick.received,now);assert.equal(tick.original?.brokerTime,price.brokerTime);
 const checked=parseTick({...tick,latencyMs:undefined},['exness'],['EURUSD'],now);
 assert.equal(checked.point,.00001);assert.equal(checked.bid,price.bid);assert.equal(checked.symbol,'EURUSD');
 assert.equal(normalizeMetaApiPrice({...price,time:price.time.replace('Z','+00:00')},spec,'EURUSD',now).eventId,tick.eventId);
});
test('MetaApi quote validation rejects local time, malformed prices, mismatched symbols and silent FX conversion',()=>{
 const price={symbol:spec.symbol,time:new Date().toISOString(),bid:1.08,ask:1.09};
 for(const patch of [{symbol:'EURUSD'},{time:'2026-10-28 13:00:00'},{time:'invalidZ'},{ask:1},{bid:true},{bid:'1.08'},{ask:Infinity}])assert.throws(()=>normalizeMetaApiPrice({...price,...patch},spec,'EURUSD'));
 assert.throws(()=>normalizeMetaApiPrice(price,spec,'EURUSDT'));
});
test('the full catalog retains native stock, non-USD, reference and disabled instruments without merging currencies',()=>{
 const native=[spec,{...spec,symbol:'AAPLm',path:'Standard\\Stocks\\AAPLm',baseCurrency:'USD',profitCurrency:'USD'},
  {...spec,symbol:'USDJPYm',path:'Standard\\Forex\\USDJPYm',baseCurrency:'USD',profitCurrency:'JPY'},
  {...spec,symbol:'USDCNYm',path:'Standard\\Forex_Indicator\\USDCNYm',baseCurrency:'USD',profitCurrency:'CNY',tradeMode:'SYMBOL_TRADE_MODE_DISABLED'},
  {...spec,symbol:'BTCUSD',baseCurrency:'BTC',profitCurrency:'USDT'}];
 const catalog=exnessInstrumentCatalog(native);
 assert.equal(catalog.length,5);assert.equal(new Set(catalog.map(i=>i.id)).size,5);
 assert.equal(catalog.find(i=>i.nativeSymbol==='EURUSDm')?.id,'EURUSD');
 assert.equal(catalog.find(i=>i.nativeSymbol==='BTCUSD')?.id,'EXNESS:BTCUSD');
 assert.equal(catalog.find(i=>i.nativeSymbol==='USDCNYm')?.tradeModeLabel,'禁止交易');
 for(const i of catalog){const s=native.find(s=>s.symbol===i.nativeSymbol)!;const price={symbol:s.symbol,time:new Date().toISOString(),bid:10,ask:11};
  const tick=normalizeMetaApiPrice(price,s,i.id);assert.equal(tick.symbol,i.id);assert.equal(tick.original?.canonicalQuote,s.profitCurrency);
 }
 assert.throws(()=>normalizeMetaApiPrice({symbol:'BTCUSD',time:new Date().toISOString(),bid:10,ask:11},native[4],'BTCUSD'));
 assert.throws(()=>normalizeMetaApiPrice({symbol:'USDJPYm',time:new Date().toISOString(),bid:10,ask:11},native[2],'USDJPY'));
});
test('MetaApi REST uses documented regional URLs, encoded symbols and auth-token without Bearer',async()=>{
 const seen:{url:string;headers:Headers}[]=[];
 const transport=(async(input:RequestInfo|URL,init?:RequestInit)=>{seen.push({url:String(input),headers:new Headers(init?.headers)});return Response.json({});}) as typeof fetch;
 const client=new MetaApiClient('test-private-token','test-account','london','agiliumtrade.ai',transport);
 await client.account();await client.accountInformation();await client.symbols();await client.specification('TEST /USD');await client.price('EURUSDm');
 const root='https://mt-client-api-v1.london.agiliumtrade.ai/users/current/accounts/test-account';
 assert.deepEqual(seen.map(r=>r.url),[`${METAAPI_PROVISIONING_URL}/users/current/accounts/test-account`,root+'/account-information',root+'/symbols',root+'/symbols/TEST%20%2FUSD/specification',root+'/symbols/EURUSDm/current-price?keepSubscription=true']);
 for(const r of seen){assert.equal(r.headers.get('auth-token'),'test-private-token');assert.equal(r.headers.get('Authorization'),null);assert.ok(!r.url.includes('test-private-token'));}
});
test('MetaApi API errors redact response bodies and retain retry timing; domain validation prevents token leakage',async()=>{
 const client=new MetaApiClient('secret','test-account','london','agiliumtrade.ai',(async()=>new Response('password=private',{status:429,headers:{'Retry-After':'30'}})) as typeof fetch);
 await assert.rejects(client.price('EURUSD'),(error:unknown)=>{assert.ok(error instanceof MetaApiError);assert.equal(error.status,429);assert.equal(error.retryAfterMs,30000);assert.ok(!error.message.includes('private'));return true;});
 for(const domain of ['agiliumtrade.ai.attacker.test','attacker.test','agiliumtrade.ai/path'])assert.throws(()=>new MetaApiClient('secret','id','london',domain));
 assert.throws(()=>new MetaApiClient('secret','id/other','london','agiliumtrade.ai'));
});

test('a second MT5 account keeps its source, native currency and instrument namespace',()=>{
 const item=exnessInstrumentCatalog([spec],'honorpro')[0];
 assert.equal(item.id,'honorpro:EURUSDm');assert.equal(item.source,'honorpro');
 assert.equal(normalizeMetaApiContract(spec,'honorpro').source,'honorpro');
 const tick=normalizeMetaApiPrice({symbol:spec.symbol,bid:1.08,ask:1.09,time:new Date().toISOString()},spec,item.id,Date.now(),'honorpro');
 assert.equal(tick.source,'honorpro');assert.equal(tick.original?.canonicalQuote,'USD');
 assert.throws(()=>normalizeMetaApiPrice({symbol:spec.symbol,bid:1.08,ask:1.09,time:new Date().toISOString()},spec,'exness:EURUSDm',Date.now(),'honorpro'));
});

test('HonorPro exact .s CFD aliases retain USD quotes and exclude the separate 24/7 gold contract',()=>{
 const gold={...spec,symbol:'XAUUSD.s',baseCurrency:'USD',profitCurrency:'USD',digits:2};
 const mappings=metaApiMappings('honorpro');
 assert.equal(resolveMetaApiSymbols([gold],mappings).XAUUSD.symbol,'XAUUSD.s');
 const price={symbol:gold.symbol,bid:4000,ask:4001,time:new Date().toISOString()};
 const tick=normalizeMetaApiPrice(price,gold,'XAUUSD',Date.now(),'honorpro');
 assert.equal(tick.source,'honorpro');assert.equal(tick.original?.nativeQuote,'USD');
 assert.equal(normalizeMetaApiContract(gold,'honorpro').currencyBase,'USD');
 assert.throws(()=>normalizeMetaApiPrice(price,{...gold,profitCurrency:'USDT'},'XAUUSD',Date.now(),'honorpro'));
 assert.throws(()=>normalizeMetaApiPrice({...price,symbol:'XAUUSD24_7.s'},{...gold,symbol:'XAUUSD24_7.s'},'XAUUSD',Date.now(),'honorpro'));
 assert.throws(()=>normalizeMetaApiPrice(price,gold,'XAUUSD'));
});
