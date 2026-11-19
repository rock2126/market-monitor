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
