export const METAAPI_PROVISIONING_URL='https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai';
export class MetaApiError extends Error {
 status:number;operation:string;retryAfterMs:number;
 constructor(status:number,operation:string,retryAfterMs=0){super(`MetaApi ${operation}: HTTP ${status}`);this.status=status;this.operation=operation;this.retryAfterMs=retryAfterMs;}
}
export class MetaApiClient {
 private token:string;private accountId:string;private region:string;private domain:string;private transport:typeof fetch;
 constructor(token:string,accountId:string,region:string,domain:string,transport:typeof fetch=globalThis.fetch.bind(globalThis)){
  if(!/^[a-zA-Z0-9-]+$/.test(accountId))throw new Error('Invalid MetaApi account ID');
  if(!/^[a-z0-9-]+$/.test(region))throw new Error('Invalid MetaApi region');
  if(!/^(?:[a-z0-9-]+\.)*agiliumtrade\.ai$/.test(domain))throw new Error('Unexpected MetaApi API domain');
  this.token=token;this.accountId=accountId;this.region=region;this.domain=domain;this.transport=transport;
 }
 private async request(url:string,operation:string){
  const response=await this.transport(url,{headers:{'auth-token':this.token,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
  if(!response.ok){
   const header=response.headers.get('retry-after'),seconds=header===null?NaN:Number(header);
   const retry=Number.isFinite(seconds)?seconds*1000:header?Date.parse(header)-Date.now():0;
   await response.body?.cancel();throw new MetaApiError(response.status,operation,Number.isFinite(retry)?Math.max(0,retry):0);
  }
  return response.json();
 }
 async account(){return this.request(`${METAAPI_PROVISIONING_URL}/users/current/accounts/${encodeURIComponent(this.accountId)}`,'account') as Promise<Record<string,unknown>>;}
 async accountInformation(){return this.request(this.url('/account-information'),'account identity') as Promise<Record<string,unknown>>;}
 async symbols(){return this.request(this.url('/symbols'),'symbol catalog') as Promise<string[]>;}
 async specification(symbol:string){return this.request(this.url(`/symbols/${encodeURIComponent(symbol)}/specification`),'symbol specification') as Promise<import('./metaapi-model.ts').MetaApiSpecification>;}
 async price(symbol:string,keepSubscription=true){return this.request(this.url(`/symbols/${encodeURIComponent(symbol)}/current-price?keepSubscription=${keepSubscription}`),'quote') as Promise<Record<string,unknown>>;}
 private url(path:string){return `https://mt-client-api-v1.${this.region}.${this.domain}/users/current/accounts/${encodeURIComponent(this.accountId)}${path}`;}
}
