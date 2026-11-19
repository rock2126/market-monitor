import type {Tick} from '../model.ts';
import {specificationAttributes} from '../contract-attributes.ts';
export interface MetaApiSpecification {
  symbol:string; digits:number; tickSize?:number; contractSize?:number; baseCurrency?:string; profitCurrency?:string; marginCurrency?:string;
  description?:string; path?:string; minVolume?:number; maxVolume?:number; volumeStep?:number; stopsLevel?:number; freezeLevel?:number; swapLong?:number; swapShort?:number;
  [key:string]:unknown;
}
export interface InstrumentMapping { candidates:string[]; baseCurrency:string; quoteCurrency:string }
export function metaApiConnectionState(account:Record<string,unknown>){
 if(account.state==='UNDEPLOYED')return {phase:'awaiting-deployment',message:'MetaApi 托管终端未部署，请在 MetaApi 完成部署'};
 if(account.state==='DEPLOY_FAILED')return {phase:'error',message:'MetaApi 托管终端部署失败，请检查 MetaApi 控制台'};
 if(account.state!=='DEPLOYED')return {phase:'connecting',message:'等待 MetaApi 托管终端部署完成'};
 if(account.connectionStatus==='DISCONNECTED_FROM_BROKER')return {phase:'connecting',message:'托管终端已连接 MetaApi，等待连接券商服务器'};
 if(account.connectionStatus==='DISCONNECTED')return {phase:'connecting',message:'托管终端已部署，尚未连接 MetaApi 行情服务'};
 if(account.connectionStatus==='CONNECTED')return {phase:'connected',message:'托管终端与券商已连接'};
 return {phase:'connecting',message:'托管终端已部署，等待确认连接状态'};
}
export const EXNESS_INSTRUMENTS:Record<string,InstrumentMapping>={
 BTCUSD:{candidates:['BTCUSD','BTCUSDm','BTCUSDc'],baseCurrency:'BTC',quoteCurrency:'USD'},
 ETHUSD:{candidates:['ETHUSD','ETHUSDm','ETHUSDc'],baseCurrency:'ETH',quoteCurrency:'USD'},
 XAUUSD:{candidates:['XAUUSD','XAUUSDm','XAUUSDc'],baseCurrency:'XAU',quoteCurrency:'USD'},
 EURUSD:{candidates:['EURUSD','EURUSDm','EURUSDc'],baseCurrency:'EUR',quoteCurrency:'USD'}
};
// HonorPro reports USD as the accounting base for these USD CFDs. These exact
// native contracts were verified on the authorized account; quote currency stays USD.
export const HONORPRO_INSTRUMENTS:Record<string,InstrumentMapping>={
 BTCUSD:{candidates:['BTCUSD.s'],baseCurrency:'USD',quoteCurrency:'USD'},
 ETHUSD:{candidates:['ETHUSD.s'],baseCurrency:'USD',quoteCurrency:'USD'},
 XAUUSD:{candidates:['XAUUSD.s'],baseCurrency:'USD',quoteCurrency:'USD'},
 EURUSD:{candidates:['EURUSD.s'],baseCurrency:'EUR',quoteCurrency:'USD'}
};
export function metaApiMappings(source='exness'){return source==='honorpro'?HONORPRO_INSTRUMENTS:source==='exness'?EXNESS_INSTRUMENTS:{};}
export function resolveMetaApiSymbols(specifications:MetaApiSpecification[],mappings=EXNESS_INSTRUMENTS):Record<string,MetaApiSpecification>{
 const result:Record<string,MetaApiSpecification>={};
 for(const [canonical,mapping] of Object.entries(mappings)){
  const found=mapping.candidates.map(native=>specifications.find(s=>s.symbol===native)).find(s=>s&&s.baseCurrency===mapping.baseCurrency&&s.profitCurrency===mapping.quoteCurrency);
  if(found)result[canonical]=found;
 }
 return result;
}
export interface ExnessInstrument {
 id:string;nativeSymbol:string;source:string;name:string;category:string;categoryLabel:string;
 tradeMode:string;tradeModeLabel:string;quoteCurrency:string|null;digits:number;point:number;
}
export function exnessInstrumentCatalog(specifications:MetaApiSpecification[],source='exness'):ExnessInstrument[]{
 const aliases=resolveMetaApiSymbols(specifications,metaApiMappings(source));
 const nativeAliases=new Map(Object.entries(aliases).map(([id,spec])=>[spec.symbol,id]));
 const labels:Record<string,string>={Forex:'外汇 / 贵金属',Stocks:'股票',Crypto:'加密货币',CryptoCross:'加密交叉盘',Indices:'指数',Idx_Enlarge:'扩展指数',Forex_Indicator:'参考指标',Energies:'能源'};
 const modes:Record<string,string>={SYMBOL_TRADE_MODE_FULL:'可交易',SYMBOL_TRADE_MODE_CLOSEONLY:'仅平仓',SYMBOL_TRADE_MODE_DISABLED:'禁止交易',SYMBOL_TRADE_MODE_LONGONLY:'仅做多',SYMBOL_TRADE_MODE_SHORTONLY:'仅做空'};
 return specifications.map(spec=>{
  const category=(spec.path??'').split('\\').slice(0,-1).join(' / ')||'其他';
  const group=(spec.path??'').split('\\').at(-2)??'';
  const tradeMode=typeof spec.tradeMode==='string'?spec.tradeMode:'UNKNOWN';
  return {id:source==='exness'?(nativeAliases.get(spec.symbol)??(spec.symbol in EXNESS_INSTRUMENTS?'EXNESS:'+spec.symbol:spec.symbol)):source+':'+spec.symbol,nativeSymbol:spec.symbol,source,name:spec.description??spec.symbol,
   category,categoryLabel:labels[group]??category,tradeMode,tradeModeLabel:modes[tradeMode]??'交易状态未提供',quoteCurrency:spec.profitCurrency??null,digits:spec.digits,point:10**-spec.digits};
 }).sort((a,b)=>a.id.localeCompare(b.id));
}
export function normalizeMetaApiContract(spec:MetaApiSpecification,source='exness'){
 if(typeof spec.symbol!=='string'||!spec.symbol.trim()||spec.symbol.length>128||!Number.isInteger(spec.digits)||spec.digits<0||spec.digits>12)throw new Error('Invalid MetaApi symbol specification');
 for(const key of ['tickSize','contractSize','minVolume','maxVolume','volumeStep','stopsLevel','freezeLevel','swapLong','swapShort']){
  if(spec[key]!=null&&(typeof spec[key]!=='number'||!Number.isFinite(spec[key])))throw new Error(`Invalid MetaApi ${key}`);
 }
 for(const key of ['tickSize','contractSize','minVolume','maxVolume','volumeStep','stopsLevel','freezeLevel'])if(spec[key]!=null&&(spec[key] as number)<0)throw new Error(`Invalid MetaApi ${key}`);
 if(spec.minVolume!=null&&spec.maxVolume!=null&&spec.minVolume>spec.maxVolume)throw new Error('Invalid MetaApi volume range');
 for(const key of ['description','path','baseCurrency','profitCurrency','marginCurrency'])if(spec[key]!=null&&typeof spec[key]!=='string')throw new Error(`Invalid MetaApi ${key}`);
 return {source,symbol:spec.symbol,name:spec.description??null,category:spec.path??null,
  contractSize:spec.contractSize??null,currencyBase:spec.baseCurrency??null,currencyProfit:spec.profitCurrency??null,currencyMargin:spec.marginCurrency??null,
  digits:spec.digits,point:10**-spec.digits,volumeMin:spec.minVolume??null,volumeMax:spec.maxVolume??null,volumeStep:spec.volumeStep??null,
  stopsLevel:spec.stopsLevel??null,freezeLevel:spec.freezeLevel??null,swapLong:spec.swapLong??null,swapShort:spec.swapShort??null,
  ...specificationAttributes(spec),raw:spec};
}
export function normalizeMetaApiPrice(price:Record<string,unknown>,spec:MetaApiSpecification,canonical:string,now=Date.now(),source='exness'):Tick {
 normalizeMetaApiContract(spec);
 const mapping=metaApiMappings(source)[canonical];
 const exactNative=canonical===spec.symbol||canonical==='EXNESS:'+spec.symbol&&source==='exness'||canonical===source+':'+spec.symbol;
 const verifiedAlias=mapping&&mapping.candidates.includes(spec.symbol)&&spec.baseCurrency===mapping.baseCurrency&&spec.profitCurrency===mapping.quoteCurrency;
 if(mapping?!verifiedAlias:!exactNative)throw new Error('Unsupported MetaApi quote currency mapping');
 if(price.symbol!==spec.symbol)throw new Error('MetaApi quote symbol mismatch');
 // brokerTime is broker-local wall time; only time is UTC and suitable for comparison.
 if(typeof price.time!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(price.time))throw new Error('MetaApi quote time must include a UTC offset');
 const time=Date.parse(price.time),bid=price.bid,ask=price.ask;
 if(!Number.isFinite(time)||typeof bid!=='number'||typeof ask!=='number'||!Number.isFinite(bid)||!Number.isFinite(ask)||bid<=0||ask<bid)throw new Error('Invalid MetaApi quote');
 return {source,symbol:canonical,bid,ask,time,received:now,point:10**-spec.digits,latencyMs:null,
  eventId:`${spec.symbol}:${time}:${bid}:${ask}`,original:{nativeSymbol:spec.symbol,nativeQuote:spec.profitCurrency,canonicalQuote:spec.profitCurrency,
   bid,ask,time,brokerTime:price.brokerTime??null,transport:'MetaApi REST'}};
}
