import {MetaApiError} from './metaapi-client.ts';
import type {Env} from '../env';
import type {MetaApiSpecification} from './metaapi-model';

export interface RpcTerminal {id:string;login:string;server:string}
export function usesMetaRpc(env:Env,source:string):boolean {
 return (JSON.parse(env.SOURCES??'[]') as {id:string;provider?:string}[]).some(s=>s.id===source&&s.provider==='metarpc');
}
export function rpcTerminal(env:Env,source:string):RpcTerminal|undefined {
 if(!usesMetaRpc(env,source))return;
 return JSON.parse(env.METARPC_TERMINALS??'{}')[source];
}

export function rpcSpecification(raw:Record<string,any>):MetaApiSpecification {
 const text=(field:string)=>raw[field]==null?undefined:String(raw[field]).replace(/^BMT5_/,'');
 return {...raw,symbol:raw.name,description:raw.symDescription,baseCurrency:raw.currencyBase,profitCurrency:raw.currencyProfit,
  marginCurrency:raw.currencyMargin,contractSize:raw.tradeContractSize,tickSize:raw.tradeTickSize,digits:raw.digits,
  minVolume:raw.volumeMin,maxVolume:raw.volumeMax,volumeStep:raw.volumeStep,stopsLevel:raw.tradeStopsLevel,freezeLevel:raw.tradeFreezeLevel,
  priceCalculationMode:text('tradeCalcMode'),executionMode:text('tradeExeMode'),tradeMode:text('tradeMode'),swapMode:text('swapMode'),
  fillingModes:raw.fillingMode,swapRollover3Days:text('swapRollover3days'),initialMargin:raw.marginInitial,maintenanceMargin:raw.marginMaintenance,
  swapRates:Object.fromEntries(['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].filter(d=>raw['swap'+d]!=null).map(d=>[d,raw['swap'+d]])),
  expirationTime:Number(raw.expirationTime)||null};
}
export class RpcFailure extends MetaApiError {
 readonly code:string;readonly retryAfterSeconds:number|null;
 constructor(code:string,retryAfterSeconds:number|null,status:number){
  super(status,code,(retryAfterSeconds??0)*1000);
  this.message=code+(retryAfterSeconds===null?'':' · 建议 '+retryAfterSeconds+' 秒后重试');
  this.code=code;this.retryAfterSeconds=retryAfterSeconds;
 }
}
export function rpcFailure(body:any,status:number,retryHeader?:string|null){
 const err=body?.error??body;
 const raw=err?.errorCode??err?.code??err?.type;
 const code=typeof raw==='string'&&/^[A-Z][A-Z_0-9]{2,79}$/.test(raw)?raw:
  Number.isInteger(err?.mqlErrorIntCode)?'MQL_'+err.mqlErrorIntCode:'METARPC_HTTP_'+status;
 const wait=err?.retryAfterSeconds??err?.RetryAfterSeconds??body?.retryAfterSeconds??retryHeader;
 return new RpcFailure(code,wait!=null&&Number.isFinite(Number(wait))?Math.max(0,Number(wait)):null,status<400?502:status);
}
export function connectionFields(data:any){
 return {state:typeof data?.state==='string'&&/^[a-zA-Z_ -]{1,64}$/.test(data.state)?data.state:null,
  terminalAlive:data?.isAlive??null,apiAlive:data?.apiIsAlive??null,brokerConnected:data?.isConnected??null};
}
export class MetaRpcClient {
 readonly terminal:RpcTerminal;
 private env:Env;
 constructor(env:Env,source:string){
  this.env=env;
  const t=rpcTerminal(env,source);if(!t?.id||!env.METARPC_API_KEY)throw Error('MetaRPC 终端未配置');this.terminal=t;
 }
 async call(path:string,params:Record<string,string>={},sessionLookup=false):Promise<any>{
  const u=new URL(path,'https://mt5.mrpc.pro');u.search=new URLSearchParams(params).toString();
  const request=()=>fetch(u,{headers:{APIKey:this.env.METARPC_API_KEY!,id:this.terminal.id},redirect:'manual',signal:AbortSignal.timeout(25000)});
  let r=await request();
  // These read-only methods can be repeated when the edge cannot reach the origin.
  if([521,522,523].includes(r.status)&&['/TickValueWithSize','/OrderCalcProfit','/AccountSummary','/ConnectionStatus','/ConnectState','/SymbolsTotal','/SymbolIsSynchronized','/MarketBookGet'].includes(path)){
   await r.body?.cancel();r=await request();
  }
  if(!r.ok)throw rpcFailure(await r.json().catch(()=>null),r.status,r.headers.get('Retry-After'));
  const j=await r.json() as any;
  if(sessionLookup && Number(j.error?.mqlErrorIntCode)===4307)return null;
  if(!j.data||j.error?.errorCode||j.error?.errorMessage)throw rpcFailure(j,r.status);return j.data;
 }
 async contractDetails(symbol:string){
  await this.accountInformation();
  const days=['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'];
  type Session={from:string;to:string};
  const quoteSessions:Record<string,Session[]>={},tradeSessions:Record<string,Session[]>={};
  const warnings:string[]=[];
  const readDay=async(day:string,kind:'Quote'|'Trade',target:Record<string,Session[]>)=>{
   const periods:Session[]=[];
   for(let index=0;index<64;index++){
    const data=await this.call('/SymbolInfoSession'+kind,{symbol,dayOfWeek:day,sessionIndex:String(index)},true);
    if(data===null){target[day]=periods;return;}
    const from=Date.parse(data.from),to=Date.parse(data.to);
    if(!Number.isFinite(from)||!Number.isFinite(to))throw Error('Invalid session boundary');
    const clock=(n:number)=>new Date(n).toISOString().slice(11,19);
    const nextDay=Math.floor(to/86400000)>Math.floor(from/86400000);
    const end=clock(to);
    periods.push({from:clock(from),to:nextDay?(end==='00:00:00'?'24:00:00':'次日 '+end):end});
   }
   throw Error('Session count exceeds limit');
  };
  for(let i=0;i<days.length;i+=2){
   await Promise.all(days.slice(i,i+2).flatMap(day=>[
    readDay(day,'Quote',quoteSessions).catch(()=>{warnings.push(day+' 报价时段');}),
    readDay(day,'Trade',tradeSessions).catch(()=>{warnings.push(day+' 交易时段');})
   ]));
  }
  const margin:Record<string,number>={};
  await Promise.all((['Buy','Sell'] as const).map(async side=>{
   try{
    const data=await this.call('/SymbolInfoMarginRate',{symbol,orderType:'ORDER_TYPE_'+side.toUpperCase()});
    for(const type of ['initial','maintenance']){
     const rate=data[type+'MarginRate'];
     if(typeof rate!=='number'||!Number.isFinite(rate)||rate<0)throw Error('Invalid margin rate');
     margin[type+'Margin'+side+'Rate']=rate;
    }
   }catch{warnings.push(side==='Buy'?'买入保证金比例':'卖出保证金比例');}
  }));
  return {quoteSessions,tradeSessions,sessionTimezone:'券商服务器时间',...margin,warnings};
 }
 async account(){const s=await this.call('/ConnectionStatus');return {login:s.account,server:s.server,state:'DEPLOYED',connectionStatus:s.isConnected?'CONNECTED':'DISCONNECTED_FROM_BROKER'};}
 async accountInformation(){
  const [a,s]=await Promise.all([this.call('/AccountSummary'),this.account()]);
  if(String(a.accountLogin)!==this.terminal.login||s.server!==this.terminal.server||s.connectionStatus!=='CONNECTED')throw Error('MetaRPC 账户身份或券商连接校验失败');
  return {...a,login:a.accountLogin,server:s.server};
 }
 async symbols():Promise<string[]>{const d=await this.call('/SymbolList');return d.Symbols??d.symbols;}
 async page(page:number,size:number,symbolName?:string):Promise<MetaApiSpecification[]>{
  const d=await this.call('/SymbolParamsMany',{pageNumber:String(page),itemsPerPage:String(size),...(symbolName?{symbolName}:{})});
  return (d.symbolInfos??[]).map(rpcSpecification);
 }
 async specification(native:string){const rows=await this.page(1,100,native),s=rows.find(r=>r.symbol===native);if(!s)throw Error('MetaRPC 合约缺失');return s;}
 async price(native:string){const [p,a]=await Promise.all([this.call('/SymbolInfoTick',{symbol:native}),this.accountInformation()]);return {...p,symbol:native,time:new Date(Number(p.timeMsc)-Number(a.utcTimezoneServerTimeShiftMinutes)*60000).toISOString()};}
 async oneLotMargin(symbol:string){
  const [account,tick]=await Promise.all([this.accountInformation(),this.call('/SymbolInfoTick',{symbol})]);
  const currency=account.accountCurrency;
  if(typeof currency!=='string'||!currency.trim())throw Error('账户币种缺失');
  const offset=account.utcTimezoneServerTimeShiftMinutes;
  const quoteTime=Number.isFinite(offset)&&Number.isFinite(tick.timeMsc)&&tick.timeMsc>0
   ? new Date(tick.timeMsc-offset*60000).toISOString():null;
  const calculate=async(orderType:string,price:number)=>{
   if(!Number.isFinite(price)||price<=0)return {price:null,amount:null,error:'缺少有效报价'};
   try{
    const data=await this.call('/OrderCalcMargin',{symbol,orderType,volume:'1',openPrice:String(price)});
    if(Number.isFinite(data.margin)&&data.margin>=0)return {price,amount:data.margin,error:null};
   }catch{/* Keep the other direction available when the terminal rejects one calculation. */}
   return {price,amount:null,error:'终端未返回有效金额'};
  };
  const [buy,sell]=await Promise.all([calculate('ORDER_TYPE_TF_BUY',tick.ask),calculate('ORDER_TYPE_TF_SELL',tick.bid)]);
  return {symbol,volume:1,currency,quoteTime,calculatedAt:new Date().toISOString(),buy,sell};
 }
 async candles(symbol:string,timeframe:string,start:string|undefined,limit:number){
  const identity=await this.accountInformation();
  const shift=Number(identity.utcTimezoneServerTimeShiftMinutes)*60;
  const minutes:Record<string,number>={'1d':1440,'1w':10080,'1mn':43200};
  const n=parseInt(timeframe),period=minutes[timeframe]??(timeframe.endsWith('h')?n*60:n);
  const code:Record<string,number>={'1d':16408,'1w':32769,'1mn':49153};
  const end=start?Math.floor(Date.parse(start)/1000)+shift:0;
  const d=await this.call('/PriceHistory',{symbol,timeframe:String(code[timeframe]??(timeframe.endsWith('h')?16384+n:n)),
   maxBars:String(limit),...(start?{fromTime:String(Math.max(1,end-period*60*(limit+1))),toTime:String(end)}:{})});
  return (d.bars??[]).filter((bar:any)=>!end||Number(bar.time)<=end).map((bar:any)=>({...bar,symbol,timeframe,
   brokerTime:new Date(Number(bar.time)*1000).toISOString().slice(0,-1),time:new Date((Number(bar.time)-shift)*1000).toISOString(),volume:bar.realVolume}));
 }
 async economics(symbol:string){
  const [a,d]=await Promise.all([this.accountInformation(),this.call('/TickValueWithSize',{symbolNames:symbol})]);
  const row=d.symbolTickSizeInfos?.find((r:any)=>(r.Name??r.name)===symbol);
  if(!row)throw Error('终端未返回该品种的每跳价值');
  return {currency:a.accountCurrency,tickSize:row.TradeTickSize??row.tradeTickSize,
   profitValue:row.TradeTickValueProfit??row.tradeTickValueProfit,lossValue:row.TradeTickValueLoss??row.tradeTickValueLoss};
 }
 async profit(symbol:string,side:string,volume:number,openPrice:number,closePrice:number){
  const a=await this.accountInformation();
  const result=await this.call('/OrderCalcProfit',{symbol,orderType:side==='buy'?'ORDER_TYPE_TF_BUY':'ORDER_TYPE_TF_SELL',
   volume:String(volume),openPrice:String(openPrice),closePrice:String(closePrice)});
  if(!Number.isFinite(result.profit)||!a.accountCurrency)throw Error('终端没有返回有效盈亏或账户币种');
  return {profit:result.profit,currency:a.accountCurrency};
 }
 async depth(symbol:string){
  const opened=await this.call('/MarketBookAdd',{symbol});
  if(!opened.openedSuccessfully)return {rows:[],available:false};
  try{
   const data=await this.call('/MarketBookGet',{symbol});
   if(!Array.isArray(data.mqlBookInfos))throw Error('盘口数据无效');
   return {available:true,rows:data.mqlBookInfos.map((r:any)=>({side:r.type,price:r.price,volume:r.volumeReal||r.volume}))};
  }finally{
   const release=await this.call('/MarketBookRelease',{symbol});
   if(!release.closedSuccessfully)throw Error('终端未确认释放盘口订阅');
  }
 }
 async stateSocket(){
  return this.upgrade('/OnConnectState',{terminalIds:this.terminal.id});
 }
 async socket(symbols:string[]){
  return this.upgrade('/OnSymbolTick',{symbolNames:symbols.join(',')});
 }
 private async upgrade(path:string,params:Record<string,string>){
  const u=new URL(path,'https://mt5.mrpc.pro');u.search=new URLSearchParams(params).toString();
  const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),15000);
  try{const r=await fetch(u,{headers:{Upgrade:'websocket',APIKey:this.env.METARPC_API_KEY!,id:this.terminal.id},signal:ac.signal,redirect:'manual'});
   if(!r.webSocket){throw rpcFailure(await r.json().catch(()=>null),r.status,r.headers.get('Retry-After'));}return r.webSocket;
  }finally{clearTimeout(timer);}
 }
}
