// Read-only namespace analytics. No tick payloads, credentials or account IDs
// are emitted. GraphQL analytics are usage evidence, not an invoice forecast.
import {readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [from,to]=process.argv.slice(2);
const start=Date.parse(from),end=Date.parse(to);
if(!Number.isFinite(start)||!Number.isFinite(end)||!/(Z|[+-]\d\d:\d\d)$/.test(from)||!/(Z|[+-]\d\d:\d\d)$/.test(to)||end<=start||end-start>31*86400000){
 throw Error('Usage: node scripts/measure-durable-usage.mjs FROM_ISO_WITH_TIMEZONE TO_ISO_WITH_TIMEZONE (up to 31 days)');
}
let token=process.env.CLOUDFLARE_API_TOKEN;
if(!token){
 for(const file of [path.join(os.homedir(),'Library/Preferences/.wrangler/config/default.toml'),path.join(os.homedir(),'.config/.wrangler/config/default.toml'),path.join(os.homedir(),'.wrangler/config/default.toml')]){
  try{token=(await readFile(file,'utf8')).match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];if(token)break;}catch{/* Try next Wrangler path. */}
 }
}
if(!token)throw Error('Cloudflare authentication required: use CLOUDFLARE_API_TOKEN or wrangler login.');
const base='https://api.cloudflare.com/client/v4';
async function api(route,body){
 const response=await fetch(base+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...body?{body:JSON.stringify(body)}:{},signal:AbortSignal.timeout(20000)});
 const data=await response.json();
 if(!response.ok||data.success===false||data.errors?.length)throw Error('Cloudflare analytics request failed; check token expiry, analytics/account read permissions and query window.');
 return data;
}
let account=process.env.CLOUDFLARE_ACCOUNT_ID;
if(!account){const {result}=await api('/accounts');if(result?.length!==1)throw Error('Set CLOUDFLARE_ACCOUNT_ID to choose the account.');account=result[0].id;}
if(!/^[a-f\d]{32}$/i.test(account))throw Error('Invalid CLOUDFLARE_ACCOUNT_ID');
const namespaces=new Map();
for(let page=1;;page++){
 const data=await api('/accounts/'+account+'/workers/durable_objects/namespaces?per_page=100&page='+page);
 for(const ns of data.result??[])if(ns.script==='market-monitor')namespaces.set(ns.id,ns.name.replace(/^market-monitor_/,''));
 if(!data.result_info?.total_pages||page>=data.result_info.total_pages)break;
}
const filter=JSON.stringify({datetime_geq:new Date(start).toISOString(),datetime_lt:new Date(end).toISOString()}).replace(/"(\w+)":/g,'$1:');
const query=`{viewer{accounts(filter:{accountTag:"${account}"}){
 durableObjectsPeriodicGroups(limit:1000,filter:${filter}){dimensions{namespaceId}sum{rowsRead rowsWritten duration inboundWebsocketMsgCount outboundWebsocketMsgCount subrequests}}
 durableObjectsInvocationsAdaptiveGroups(limit:1000,filter:${filter}){dimensions{namespaceId type}sum{requests errors}}
}}}`;
const result=(await api('/graphql',{query})).data?.viewer?.accounts?.[0];
if(!result)throw Error('No analytics account returned.');
const usage=new Map([...namespaces].map(([id,name])=>[id,{name,rowsWritten:0,rowsRead:0,duration:0,inboundWebsocketMsgCount:0,outboundWebsocketMsgCount:0,subrequests:0,requestsByType:{},errors:0}]));
for(const row of result.durableObjectsPeriodicGroups){const item=usage.get(row.dimensions.namespaceId);if(item)for(const [key,n] of Object.entries(row.sum))item[key]+=n;}
for(const row of result.durableObjectsInvocationsAdaptiveGroups){const item=usage.get(row.dimensions.namespaceId);if(item){item.requestsByType[row.dimensions.type]=(item.requestsByType[row.dimensions.type]??0)+row.sum.requests;item.errors+=row.sum.errors;}}
const rows=[...usage.values()].sort((a,b)=>b.rowsWritten-a.rowsWritten);
console.log(JSON.stringify({script:'market-monitor',from:new Date(start).toISOString(),toExclusive:new Date(end).toISOString(),checkedAt:new Date().toISOString(),source:'Cloudflare GraphQL Analytics',note:'Raw analytics; request counters are not billable requests. Incoming WebSocket messages have a 20:1 billing ratio. Includes no monthly allowance or billing-unit rounding.',totalRowsWritten:rows.reduce((n,row)=>n+row.rowsWritten,0),namespaces:rows},null,2));
