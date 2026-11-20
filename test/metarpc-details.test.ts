import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MetaRpcClient} from '../src/providers/metarpc.ts';
import type {Env} from '../src/env.ts';

test('MetaRPC detail preserves split sessions, full-day endpoints, closed days and zero margin rates',async()=>{
 const env={SOURCES:'[{"id":"fixture","provider":"metarpc"}]',METARPC_API_KEY:'test',METARPC_TERMINALS:'{"fixture":{"id":"t","server":"s","login":"1"}}'} as Env;
 const client=new MetaRpcClient(env,'fixture');
 client.accountInformation=async()=>({login:'1',server:'s'});
 client.call=async(path,params={})=>{
  if(path==='/SymbolInfoMarginRate')return {initialMarginRate:params.orderType==='ORDER_TYPE_BUY'?1:2,maintenanceMarginRate:0};
  if(params.dayOfWeek==='TUESDAY'&&path.endsWith('Quote'))throw Error('unavailable');
  if(params.dayOfWeek!=='MONDAY')return null;
  return [{from:'1970-01-01T01:00:00Z',to:'1970-01-01T12:00:00Z'},{from:'1970-01-01T13:00:00Z',to:'1970-01-02T00:00:00Z'}][Number(params.sessionIndex)]??null;
 };
 const data=await client.contractDetails('GOLD');
 assert.deepEqual(data.tradeSessions.MONDAY,[{from:'01:00:00',to:'12:00:00'},{from:'13:00:00',to:'24:00:00'}]);
 assert.deepEqual(data.tradeSessions.SUNDAY,[]);
 assert.equal(data.quoteSessions.TUESDAY,undefined);
 assert.equal(data.warnings.length,1);
 assert.equal(data['maintenanceMarginSellRate' as keyof typeof data],0);
});

test('one-lot estimates use ask and bid from one tick and preserve the account currency and valid zero amounts',async()=>{
 const env={SOURCES:'[{"id":"fixture","provider":"metarpc"}]',METARPC_API_KEY:'test',METARPC_TERMINALS:'{"fixture":{"id":"t","server":"s","login":"1"}}'} as Env;
 const client=new MetaRpcClient(env,'fixture');
 client.accountInformation=async()=>({accountCurrency:'UST',utcTimezoneServerTimeShiftMinutes:120});
 const calls:Record<string,string>[]=[];
 client.call=async(path,params={})=>{
  if(path==='/SymbolInfoTick')return {ask:101,bid:99,timeMsc:Date.UTC(2026,10,19,12)};
  assert.equal(path,'/OrderCalcMargin');
  calls.push(params);
  if(params.orderType==='ORDER_TYPE_TF_SELL')throw Error('unavailable');
  return {margin:0};
 };
 const estimate=await client.oneLotMargin('GOLD.s');
 assert.deepEqual(calls,[
  {symbol:'GOLD.s',orderType:'ORDER_TYPE_TF_BUY',volume:'1',openPrice:'101'},
  {symbol:'GOLD.s',orderType:'ORDER_TYPE_TF_SELL',volume:'1',openPrice:'99'}
 ]);
 assert.equal(estimate.currency,'UST');
 assert.equal(estimate.quoteTime,'2026-11-19T10:00:00.000Z');
 assert.equal(estimate.buy.amount,0);
 assert.equal(estimate.sell.amount,null);
});

test('book subscription is released after a failed read, zero profit and tick values survive',async()=>{
 const env={SOURCES:'[{"id":"fixture","provider":"metarpc"}]',METARPC_API_KEY:'test',METARPC_TERMINALS:'{"fixture":{"id":"t","server":"s","login":"1"}}'} as Env;
 const c=new MetaRpcClient(env,'fixture'),calls:string[]=[];
 c.accountInformation=async()=>({accountCurrency:'UST'});
 c.call=async(path,p={})=>{
  calls.push(path);
  if(path==='/MarketBookGet')throw Error('unavailable');
  if(path==='/MarketBookRelease')return {closedSuccessfully:true};
  if(path==='/MarketBookAdd')return {openedSuccessfully:true};
  if(path==='/OrderCalcProfit'){assert.equal(p.orderType,'ORDER_TYPE_TF_SELL');return {profit:0};}
  return {symbolTickSizeInfos:[{Name:'A',TradeTickSize:1,TradeTickValueLoss:0,TradeTickValueProfit:2}]};
 };
 await assert.rejects(c.depth('A'),/unavailable/);
 assert.deepEqual(calls,['/MarketBookAdd','/MarketBookGet','/MarketBookRelease']);
 assert.deepEqual(await c.profit('A','sell',1,2,2),{profit:0,currency:'UST'});
 assert.deepEqual(await c.economics('A'),{currency:'UST',tickSize:1,profitValue:2,lossValue:0});
});
