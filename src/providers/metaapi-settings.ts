import type {Env} from '../env';
export const METAAPI_SOURCES=['exness','honorpro','vantage','xm','lex','easymarkets'] as const;
// Separate the streaming runtime from long-lived legacy polling instances.
// Contract catalogs and quote room names are unchanged.
export function providerObjectName(env:Env,source:string){return env.METAAPI_STREAMING==='true'?'stream-v5:'+source:source;}
export function providerSettings(env:Env,source:string):Env {
 // An absent second account must never inherit the legacy Exness credentials.
 let registry:Record<string,{accountId?:string;region?:string;apiDomain?:string;login?:string;server?:string}>={};
 try{registry=JSON.parse(env.METAAPI_ACCOUNTS_JSON??'{}');}catch{return {...env,METAAPI_ACCOUNT_ID:undefined};}
 const account=registry?.[source];
 if(source==='exness'&&!account)return env;
 return {...env,METAAPI_ACCOUNT_ID:account?.accountId,METAAPI_REGION:account?.region,METAAPI_DOMAIN:account?.apiDomain,
  METAAPI_EXPECTED_LOGIN:account?.login,METAAPI_EXPECTED_SERVER:account?.server};
}
export function providerUrl(path:string,source:string){return 'https://metaapi'+path+'?'+new URLSearchParams({source});}

export function providerSetupRequired(env:Env,source:string){
 try{return JSON.parse(env.METAAPI_ACCOUNTS_JSON??'{}')?.[source]?.setupRequired==='server-profile'?'server-profile':undefined;}catch{return undefined;}
}
