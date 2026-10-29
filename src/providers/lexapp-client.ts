import type {Env} from '../env';
import {appInstrument,type AppInstrument} from './lexapp-model.ts';
export class LexAppClient {
 readonly api:string;readonly ws:string;
 constructor(env:Pick<Env,'LEXAPP_API_URL'|'LEXAPP_WS_URL'>){
  const api=new URL(env.LEXAPP_API_URL??''),ws=new URL(env.LEXAPP_WS_URL??'');
  if(api.protocol!=='https:'||ws.protocol!=='https:'||[api,ws].some(u=>u.username||u.password||u.search||u.hash||u.pathname!=='/'))throw Error('Invalid Lex App endpoints');
  this.api=api.origin;this.ws=ws.origin;
 }
 async request(path:string,method='GET'){
  const response=await fetch(this.api+path,{method,headers:{'X-Language':'en-US',Accept:'application/json'},signal:AbortSignal.timeout(15000)});
  if(!response.ok){await response.body?.cancel();throw Error('Lex App HTTP '+response.status);}
  const body=await response.json() as {code:number;data:Record<string,any>};
  if(body.code!==0||!body.data)throw Error('Lex App service unavailable');return body.data;
 }
 async instruments():Promise<AppInstrument[]>{
  const first=await this.request('/api/cfd/v1/market/instruments?size=50&pageNo=1');
  if(!Number.isInteger(first.total)||first.total<1||first.total>2500||!Array.isArray(first.items))throw Error('Invalid Lex App catalog');
  const items:AppInstrument[]=first.items.map(appInstrument);
  for(let page=2;page<=Math.ceil(first.total/50);page++){
   const next=await this.request('/api/cfd/v1/market/instruments?size=50&pageNo='+page);
   if(next.total!==first.total||!Array.isArray(next.items))throw Error('Lex App catalog changed during sync');
   items.push(...next.items.map(appInstrument));
  }
  if(items.length!==first.total||new Set(items.map(i=>i.symbol)).size!==items.length||new Set(items.map(i=>i.instrumentId)).size!==items.length)throw Error('Incomplete or ambiguous Lex App catalog');
  return items;
 }
 detail(instrumentId:string){return this.request('/api/cfd/v1/market/instruments/'+encodeURIComponent(instrumentId)+'?timezone=Etc%2FUTC');}
 async ticketUrl(){
  const t=await this.request('/api/cfd/v1/market/ws-ticket','POST');
  if(typeof t.ticket!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(t.ticket)||t.websocketPath!=='/ws/cfd/v1/market'||!Number.isSafeInteger(t.expiresAtMsc)||t.expiresAtMsc<=Date.now())throw Error('Invalid Lex App ticket');
  const url=new URL(t.websocketPath,this.ws);url.searchParams.set('ticket',t.ticket);return url;
 }
}
