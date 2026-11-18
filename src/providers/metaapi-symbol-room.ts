import {activeMetaApiSource,providerSettings,providerObjectName,providerUrl} from './metaapi-settings';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../env';
import {parseTick} from '../model';
import {MetaApiClient,MetaApiError} from './metaapi-client';
import {exnessInstrumentCatalog,normalizeMetaApiPrice,type MetaApiSpecification} from './metaapi-model';
import {comparisonIdentity} from './comparison-model';
interface WatchState {
 source?:string; symbol?:string;nativeSymbol?:string;comparison?:boolean;requestedUntil:number;phase:string;message:string;failures:number;
 accountKey?:string;checkedIdentityAt?:number;lastQuoteAt?:number;lastPollAt?:number;
}
// One object per requested native instrument. Idle instruments retain history without polling.
export class MetaApiSymbolRoom extends DurableObject<Env>{
 private state:WatchState={requestedUntil:0,phase:'idle',message:'选择品种后读取行情',failures:0};
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);ctx.blockConcurrencyWhile(async()=>{this.state=await ctx.storage.get<WatchState>('state')??this.state;});}
 private store(){return this.ctx.storage.put('state',this.state);}
 private get source(){return this.state.source??'exness';}
 private get settings(){return providerSettings(this.env,this.source);}
 private provider(){return this.env.METAAPI.get(this.env.METAAPI.idFromName(providerObjectName(this.env,this.source)));}
 private publicState(){const {accountKey,...state}=this.state;return state;}
 async fetch(request:Request):Promise<Response>{
  const path=new URL(request.url).pathname;
  if(path==='/status')return Response.json(this.publicState(),{headers:{'Cache-Control':'no-store'}});
  if(path!=='/watch'||request.method!=='POST')return new Response('Not found',{status:404});
  const {symbol,nativeSymbol,source='exness',comparison=false}=await request.json() as {symbol:string;nativeSymbol:string;source?:string;comparison?:boolean};
  if(!activeMetaApiSource(this.env,source)||this.state.source&&this.state.source!==source)return new Response('Invalid provider identity',{status:409});
  this.state.source=source;
  if(typeof symbol!=='string'||typeof nativeSymbol!=='string'||!symbol||symbol.length>128||nativeSymbol.length>128)return Response.json({error:'Invalid symbol'},{status:400});
  if(this.state.symbol&&(this.state.symbol!==symbol||this.state.nativeSymbol!==nativeSymbol||Boolean(this.state.comparison)!==comparison))return Response.json({error:'Instrument identity changed'},{status:409});
  const provider=await(await this.provider().fetch(providerUrl('/status',this.source))).json() as {enabled:boolean;configured:boolean};
  if(!provider.configured||!provider.enabled){this.state.phase='stopped';this.state.message='行情读取未启动';await this.store();return Response.json(this.publicState());}
  Object.assign(this.state,{symbol,nativeSymbol,comparison,requestedUntil:Date.now()+90000});
  if(['idle','stopped'].includes(this.state.phase)){this.state.phase='connecting';this.state.message='正在读取所选品种';}
  await this.store();if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1);
  return Response.json(this.publicState());
 }
 async alarm(){
  if(!activeMetaApiSource(this.env,this.source)){
   this.state.phase='stopped';this.state.message='来源已移除';
   await this.ctx.storage.deleteAlarm();await this.store();return;
  }
  if(this.env.METAAPI_STREAMING==='true')return;
  if(!this.state.symbol||!this.state.nativeSymbol||Date.now()>this.state.requestedUntil){this.state.phase='idle';await this.store();return;}
  const interval=Math.min(30000,Math.max(1000,Number(this.env.METAAPI_POLL_MS)||2500));let delay=interval;
  try{
   const provider=await(await this.provider().fetch(providerUrl('/status',this.source))).json() as {enabled:boolean;configured:boolean};
   if(!provider.enabled||!provider.configured){this.state.phase='stopped';this.state.message='行情读取已停止';return;}
   const lookup='https://contracts/lookup?'+new URLSearchParams({source:this.source,symbol:this.state.nativeSymbol});
   const response=await this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all')).fetch(lookup);
   if(!response.ok){this.state.phase='unavailable';this.state.message='该品种已不在账户合约目录中';return;}
   const row=await response.json() as {raw:MetaApiSpecification};
   const spec=row.raw;
   const nativeId=exnessInstrumentCatalog([spec],this.source)[0]?.id;
   if(this.state.comparison?comparisonIdentity(spec,this.source)?.id!==this.state.symbol:this.state.symbol!==spec.symbol&&nativeId!==this.state.symbol)throw new Error('品种映射与实际目录不一致');
   const client=new MetaApiClient(this.settings.METAAPI_TOKEN!,this.settings.METAAPI_ACCOUNT_ID!,this.settings.METAAPI_REGION!,this.settings.METAAPI_DOMAIN!);
   if(this.state.accountKey!==this.settings.METAAPI_ACCOUNT_ID){this.state.accountKey=this.settings.METAAPI_ACCOUNT_ID;this.state.checkedIdentityAt=undefined;}
   if(!this.state.checkedIdentityAt||Date.now()-this.state.checkedIdentityAt>60000){
    const identity=await client.accountInformation();
    if(String(identity.login)!==this.settings.METAAPI_EXPECTED_LOGIN||identity.server!==this.settings.METAAPI_EXPECTED_SERVER)throw new Error('MetaApi 终端账户身份不匹配');
    this.state.checkedIdentityAt=Date.now();
   }
   const price=await client.price(spec.symbol),tick=normalizeMetaApiPrice(price,spec,this.state.comparison?nativeId:this.state.symbol,Date.now(),this.source);
   tick.symbol=this.state.symbol;
   this.state.lastPollAt=Date.now();this.state.lastQuoteAt=tick.time;
   if(Date.now()-tick.time>86400000){this.state.phase='stale';this.state.message='仅有历史报价，可能休市或停止报价';this.state.failures=0;delay=30000;return;}
   const checked=parseTick({...tick,latencyMs:undefined},[this.source],[this.state.symbol]);
   const stored=await this.env.QUOTES.get(this.env.QUOTES.idFromName(this.state.symbol)).fetch('https://room/',{method:'POST',body:JSON.stringify([checked])});
   if(!stored.ok)throw new Error('行情存储失败');
   this.state.phase=Date.now()-tick.time>10000?'stale':'live';this.state.message=this.state.phase==='live'?'所选品种行情已连接':'最近报价已过期，可能休市或停止报价';this.state.failures=0;
  }catch(error){
   this.state.failures++;this.state.phase='error';
   this.state.message=error instanceof MetaApiError?`报价服务暂时不可用（HTTP ${error.status}），自动重试`:error instanceof Error?error.message:'暂无有效报价，自动重试';
   delay=Math.min(60000,interval*2**Math.min(6,this.state.failures));
   if(error instanceof MetaApiError)delay=Math.max(delay,Math.min(error.retryAfterMs,300000));
  }finally{
   await this.store();if(!['stopped','unavailable'].includes(this.state.phase)&&Date.now()<=this.state.requestedUntil)await this.ctx.storage.setAlarm(Date.now()+delay);
  }
 }
}
