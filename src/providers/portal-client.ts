import {MetaApiError, METAAPI_PROVISIONING_URL} from './metaapi-client';
import {providerSettings} from './metaapi-settings';
import type {Env} from '../env';
export const BILLING_URL='https://billing-api-v1.agiliumtrade.agiliumtrade.ai';
export class PortalUpstreamError extends MetaApiError {code:string;constructor(status:number,operation:string,code='UPSTREAM_ERROR',retry=0){super(status,operation,retry);this.code=code;}}
export class PortalClient {
 private settings:Env;
 constructor(private env:Env,source:string,private transport:typeof fetch=globalThis.fetch.bind(globalThis)){
  this.settings=providerSettings(env,source);const s=this.settings;
  if(!s.METAAPI_TOKEN||!s.METAAPI_ACCOUNT_ID)throw new PortalUpstreamError(503,'configuration','NOT_CONFIGURED');
  if(!/^[a-zA-Z0-9-]+$/.test(s.METAAPI_ACCOUNT_ID)||!/^[a-z0-9-]+$/.test(s.METAAPI_REGION??'')||!/^(?:[a-z0-9-]+\.)*agiliumtrade\.ai$/.test(s.METAAPI_DOMAIN??''))throw new PortalUpstreamError(503,'configuration','NOT_CONFIGURED');
 }
 private root(service:string){return `https://${service}.${this.settings.METAAPI_REGION}.${this.settings.METAAPI_DOMAIN}/users/current/accounts/${encodeURIComponent(this.settings.METAAPI_ACCOUNT_ID!)}`;}
 private async get(url:string,operation:string,timeout=25000):Promise<any>{
  let r:Response;try{r=await this.transport(url,{method:'GET',headers:{'auth-token':this.settings.METAAPI_TOKEN!,Accept:'application/json'},signal:AbortSignal.timeout(timeout),redirect:'manual'});}catch{throw new PortalUpstreamError(504,operation,'UPSTREAM_TIMEOUT');}
  if(!r.ok||r.status===202){
   let code=r.status===202?'UPSTREAM_PENDING':'UPSTREAM_ERROR';
   // Classify known errors without returning the provider's private response.
   const text=(await r.text()).slice(0,12000);
   if(r.status===403&&/enable.*(?:metastats|feature)|metastats.*enable/i.test(text))code='FEATURE_DISABLED';
   const retry=Number(r.headers.get('retry-after'));throw new PortalUpstreamError(r.status,operation,code,Number.isFinite(retry)?Math.max(0,retry*1000):0);
  }
  try{return await r.json();}catch{throw new PortalUpstreamError(502,operation,'INVALID_RESPONSE');}
 }
 account(){return this.get(`${METAAPI_PROVISIONING_URL}/users/current/accounts/${encodeURIComponent(this.settings.METAAPI_ACCOUNT_ID!)}`,'account configuration');}
 information(){return this.get(this.root('mt-client-api-v1')+'/account-information','account information');}
 async identity(){const info=await this.information();if(String(info.login)!==this.settings.METAAPI_EXPECTED_LOGIN||info.server!==this.settings.METAAPI_EXPECTED_SERVER)throw new PortalUpstreamError(409,'account identity','IDENTITY_MISMATCH');return info;}
 metrics(includeOpen:boolean){return this.get(this.root('metastats-api-v1')+'/metrics?includeOpenPositions='+includeOpen,'MetaStats metrics',60000);}
 trades(start:string,end:string,offset:number,limit:number){return this.get(this.root('metastats-api-v1')+`/historical-trades/${encodeURIComponent(start)}/${encodeURIComponent(end)}?`+new URLSearchParams({offset:String(offset),limit:String(limit),updateHistory:'true'}),'MetaStats history',60000);}
 openTrades(){return this.get(this.root('metastats-api-v1')+'/open-trades','MetaStats open trades',60000);}
 history(symbol:string,kind:string,timeframe:string,start:string|undefined,offset:number,limit:number){
  const q=new URLSearchParams({limit:String(limit)});if(start)q.set('startTime',start);if(kind==='ticks')q.set('offset',String(offset));
  return this.get(this.root('mt-market-data-client-api-v1')+`/historical-market-data/symbols/${encodeURIComponent(symbol)}/`+(kind==='ticks'?'ticks':`timeframes/${encodeURIComponent(timeframe)}/candles`)+'?'+q,'historical market data',60000);
 }
 billing(path:string){if(!/^\/(?:balance|billing-statuses|bills(?:\/(?:pending|[a-zA-Z0-9-]+))?)(?:\?(?:offset=\d+&limit=\d+))?$/.test(path))throw Error('Invalid billing read');return this.get(BILLING_URL+'/users/current'+path,'billing');}
}
