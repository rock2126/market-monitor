import {parseTick} from '../model.ts';
import type {Contract} from '../contracts.ts';
import type {MetaApiSpecification} from './metaapi-model.ts';

export const LEXAPP_SOURCE='lexapp';
export interface AppInstrument {instrumentId:string;symbol:string;displayName:string;assetClass:string;digits:number;[key:string]:unknown}
const days=['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'];
const categories:Record<string,string>={FOREX:'Forex',CRYPTO:'Crypto',CRYPTOCURRENCY:'Crypto',STOCK:'Stocks',EQUITY:'Stocks',INDEX:'Indices',INDICES:'Indices',COMMODITY:'Commodities',ENERGY:'Energies',METAL:'Metals'};
export function appInstrument(value:unknown):AppInstrument {
 const i=value as AppInstrument;
 if(!i||typeof i.instrumentId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(i.instrumentId)||typeof i.symbol!=='string'||!i.symbol.trim()||i.symbol.length>100||typeof i.displayName!=='string'||typeof i.assetClass!=='string'||!Number.isInteger(i.digits)||i.digits<0||i.digits>12)throw Error('Invalid Lex App instrument');
 return i;
}
function number(value:unknown,nullable=true):number|null {
 if(value==null&&nullable)return null;
 if(typeof value!=='number'&&(typeof value!=='string'||!/^[-+]?\d+(?:\.\d+)?$/.test(value)))throw Error('Invalid Lex App decimal');
 const n=Number(value);if(!Number.isFinite(n))throw Error('Invalid Lex App decimal');return n;
}
export function appContract(item:AppInstrument,detail:Record<string,any>):Contract {
 appInstrument(item);
 if(detail.instrumentId!==item.instrumentId||detail.symbol!==item.symbol||!Number.isInteger(detail.digits)||detail.digits<0||detail.digits>12)throw Error('Lex App specification identity mismatch');
 const point=number(detail.point,false)!;if(point<=0||Math.abs(point-10**-detail.digits)>point*1e-10)throw Error('Lex App point/digits mismatch');
 for(const currency of ['baseCurrency','quoteCurrency'])if(detail[currency]!=null&&(typeof detail[currency]!=='string'||!/^[A-Za-z0-9._-]{1,16}$/.test(detail[currency])))throw Error('Invalid Lex App currency');
 const swap=detail.swap??{},margin=detail.margin??{};
 const rates=swap.dailyMultipliers?days.map(day=>number(swap.dailyMultipliers[day])):null;
 const sessions=detail.tradingTime?.timezone==='Etc/UTC'&&Array.isArray(detail.tradingTime.days)?Object.fromEntries(detail.tradingTime.days.map((day:any)=>{
  if(!days.includes(day.day)||!Array.isArray(day.ranges))throw Error('Invalid Lex App sessions');
  return [day.day,day.closed?[]:day.ranges.map((r:any)=>{
   if(!/^\d{2}:\d{2}(?::\d{2})?$/.test(r.open)||!/^\d{2}:\d{2}(?::\d{2})?$/.test(r.close))throw Error('Invalid Lex App session time');
   return {from:r.open,to:r.close};
  })];
 })):null;
 const category=item.assetClass==='COMMODITY'&&['BRTSPOT','WTISPOT','NG'].includes(item.symbol)?'Energies':categories[item.assetClass]??item.assetClass;
 return {source:LEXAPP_SOURCE,symbol:item.symbol,name:detail.description||detail.displayName,category,
  contractSize:number(detail.contractSize),currencyBase:detail.baseCurrency??null,currencyProfit:detail.quoteCurrency??null,currencyMargin:margin.currency??null,
  digits:detail.digits,point,volumeMin:number(detail.minLot),volumeMax:number(detail.maxLot),volumeStep:number(detail.volumeStep),
  swapLong:number(swap.longRate),swapShort:number(swap.shortRate),swapCalculationType:swap.mode??null,swapRates:rates,
  swapRollover3Days:Number.isInteger(swap.tripleDayOfWeek)?days[swap.tripleDayOfWeek%7]??null:null,
  calculationMode:margin.calculationMode??null,initialMargin:number(margin.initial),maintenanceMargin:number(margin.maintenance),
  initialMarginBuyRate:number(margin.initialBuyRate),initialMarginSellRate:number(margin.initialSellRate),maintenanceMarginBuyRate:number(margin.maintenanceBuyRate),maintenanceMarginSellRate:number(margin.maintenanceSellRate),
  tradeSessions:sessions,quoteSessions:null,sessionTimezone:'Etc/UTC',raw:{...detail,marketListItem:item},provider:'Lex App REST',configurationSource:detail.configurationSource??null};
}
export function appSpecification(row:Contract):MetaApiSpecification {
 return {symbol:row.symbol,digits:Number(row.digits),baseCurrency:row.currencyBase as string,profitCurrency:row.currencyProfit as string,
  description:row.name,path:row.category,contractSize:row.contractSize==null?undefined:Number(row.contractSize),expirationTime:null,optionStrike:null};
}
export function appTick(message:Record<string,any>,row:Contract,symbol:string,received=Date.now()) {
 const raw=row.raw as Record<string,any>;
 if(message.type!=='TICKER'||message.instrumentId!==raw.instrumentId)throw Error('Lex App ticker identity mismatch');
 if(message.digits!==row.digits||number(message.point,false)!==row.point)throw Error('Lex App ticker precision mismatch');
 if(!Number.isSafeInteger(message.sourceTimeMsc)||!Number.isSafeInteger(message.publishedTimeMsc)||typeof message.stale!=='boolean'||!['OPEN','CLOSED','STALE','VIEW_ONLY'].includes(message.marketStatus))throw Error('Invalid Lex App ticker metadata');
 if(message.priceBasis!=='BID'||!Array.isArray(message.flags)||message.flags.some((v:unknown)=>typeof v!=='string'))throw Error('Invalid Lex App ticker flags');
 const tick={source:LEXAPP_SOURCE,symbol,bid:number(message.bid,false)!,ask:number(message.ask,false)!,point:number(message.point,false)!,time:message.sourceTimeMsc,
  eventId:`${message.instrumentId}:${message.sourceTimeMsc}:${message.bid}:${message.ask}:${message.stale}:${message.marketStatus}`,
  original:{transport:'Lex App WebSocket',nativeSymbol:row.symbol,instrumentId:message.instrumentId,nativeQuote:row.currencyProfit??null,canonicalQuote:row.currencyProfit??null,
   bid:message.bid,ask:message.ask,time:message.sourceTimeMsc,publishedTimeMsc:message.publishedTimeMsc,stale:message.stale,marketStatus:message.marketStatus,flags:message.flags,
   sourceEpoch:message.sourceEpoch??null,sourceSequence:message.sourceSequence??null,upstreamMerged:true}};
 return parseTick(tick,[LEXAPP_SOURCE],[symbol],received);
}
