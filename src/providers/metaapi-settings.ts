import type {Env} from '../env';
export const METAAPI_SOURCES=['honorpro','vantage','lex'] as const;
export function activeMetaApiSource(env:Env,source:string){
 return METAAPI_SOURCES.includes(source as typeof METAAPI_SOURCES[number])&&
  (JSON.parse(env.SOURCES) as {id:string}[]).some(item=>item.id===source);
}
// Separate the streaming runtime from long-lived legacy polling instances.
// Contract catalogs and quote room names are unchanged.
export function providerObjectName(env:Env,source:string){return env.METAAPI_STREAMING==='true'?'stream-v5:'+source:source;}
export function providerSettings(env:Env,source:string):Env {
 let registry:Record<string,{accountId?:string;region?:string;apiDomain?:string;login?:string;server?:string}>={};
 try{registry=JSON.parse(env.METAAPI_ACCOUNTS_JSON??'{}');}catch{return {...env,METAAPI_ACCOUNT_ID:undefined};}
 const account=registry?.[source];
 return {...env,METAAPI_ACCOUNT_ID:account?.accountId,METAAPI_REGION:account?.region,METAAPI_DOMAIN:account?.apiDomain,
  METAAPI_EXPECTED_LOGIN:account?.login,METAAPI_EXPECTED_SERVER:account?.server};
}
export function providerUrl(path:string,source:string){return 'https://metaapi'+path+'?'+new URLSearchParams({source});}

export function providerSetupRequired(env:Env,source:string){
 try{return JSON.parse(env.METAAPI_ACCOUNTS_JSON??'{}')?.[source]?.setupRequired==='server-profile'?'server-profile':undefined;}catch{return undefined;}
}
