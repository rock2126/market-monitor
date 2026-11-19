import {rpcTerminal,usesMetaRpc} from './metarpc.ts';
import type {Env} from '../env';
export const METAAPI_SOURCES=['honorpro','vantage','bybit'] as const;
export function activeMetaApiSource(env:Env,source:string){
 return METAAPI_SOURCES.includes(source as typeof METAAPI_SOURCES[number])&&
  (JSON.parse(env.SOURCES) as {id:string}[]).some(item=>item.id===source);
}
// An explicit account replacement starts fresh collectors and sockets. Existing
// sources keep their object names; published contracts and quote histories stay.
function replacementSuffix(env:Env,source:string){
 if(usesMetaRpc(env,source))return ':metarpc-v2:'+(rpcTerminal(env,source)?.id??'pending');
 try{
  const account=JSON.parse(env.METAAPI_ACCOUNT_OVERRIDES_JSON??'{}')?.[source],id=account?.accountId;
  if(typeof id==='string'&&/^[a-zA-Z0-9-]+$/.test(id))return ':account:'+id;
  if(['server-profile','account-provisioning'].includes(account?.setupRequired)&&typeof account.login==='string'&&/^\d+$/.test(account.login)&&typeof account.server==='string'&&account.server.length>0&&account.server.length<=128)return ':setup:'+account.login+':'+encodeURIComponent(account.server);
  return '';
 }catch{return '';}
}
export function providerObjectName(env:Env,source:string){return (env.METAAPI_STREAMING==='true'?'stream-v5:'+source:source)+replacementSuffix(env,source);}
export function providerCatalogName(env:Env,source:string){return source+replacementSuffix(env,source);}
type AccountSettings={accountId?:string;region?:string;apiDomain?:string;login?:string;server?:string;setupRequired?:string};
function accountSettings(env:Env,source:string):AccountSettings|undefined {
 if(!METAAPI_SOURCES.includes(source as typeof METAAPI_SOURCES[number]))return undefined;
 // Replace one account without rewriting other sources' deployed secret registry.
 const overrides=JSON.parse(env.METAAPI_ACCOUNT_OVERRIDES_JSON??'{}');
 if(Object.hasOwn(overrides,source))return overrides[source];
 return JSON.parse(env.METAAPI_ACCOUNTS_JSON??'{}')?.[source];
}
export function providerSettings(env:Env,source:string):Env {
 let account:AccountSettings|undefined;
 try{account=accountSettings(env,source);}catch{return {...env,METAAPI_ACCOUNT_ID:undefined};}
 return {...env,METAAPI_ACCOUNT_ID:account?.accountId,METAAPI_REGION:account?.region,METAAPI_DOMAIN:account?.apiDomain,
  METAAPI_EXPECTED_LOGIN:account?.login,METAAPI_EXPECTED_SERVER:account?.server};
}
export function providerUrl(path:string,source:string){return 'https://metaapi'+path+'?'+new URLSearchParams({source});}

export function providerSetupRequired(env:Env,source:string){
 try{const setup=accountSettings(env,source)?.setupRequired;return setup==='server-profile'||setup==='account-provisioning'?setup:undefined;}catch{return undefined;}
}

export function visibleMetaApiStreamState(control:{enabled:boolean;phase:string;message:string},stream:Record<string,unknown>|null){
 if(stream&&stream.phase==='idle'&&control.enabled)return {...stream,phase:control.phase,message:control.message};
 return stream??{};
}
