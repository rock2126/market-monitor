import {MetaRpcClient,rpcTerminal,usesMetaRpc} from './providers/metarpc';
import type {Env} from './env';
import {METAAPI_SOURCES,providerSettings} from './providers/metaapi-settings';
import {PortalClient,PortalUpstreamError} from './providers/portal-client';
const headers={'Cache-Control':'no-store, private','Pragma':'no-cache','Vary':'Cookie, Authorization','X-Content-Type-Options':'nosniff'};
const reply=(data:unknown,status=200,extra:Record<string,string>={})=>Response.json(data,{status,headers:{...headers,...extra}});
const pick=(value:any,keys:string[])=>Object.fromEntries(keys.filter(k=>value?.[k]!==undefined).map(k=>[k,value[k]]));
const sessionName='__Host-monitor-portal';
const encoder=new TextEncoder();
async function key(secret:string){return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function signature(secret:string,message:string){const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',await key(secret),encoder.encode(message)));return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
async function equal(a:string,b:string){const [x,y]=await Promise.all([a,b].map(s=>crypto.subtle.digest('SHA-256',encoder.encode(s))));return new Uint8Array(x).every((v,i)=>v===new Uint8Array(y)[i]);}
async function authorized(request:Request,env:Env){
 if(env.PORTAL_PUBLIC_READ==='true')return true;
 if(!env.PORTAL_ACCESS_TOKEN)return false;
 if(request.headers.get('Authorization')?.startsWith('Bearer '))return equal(request.headers.get('Authorization')!.slice(7),env.PORTAL_ACCESS_TOKEN);
 const token=request.headers.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith(sessionName+'='))?.slice(sessionName.length+1);
 if(!token)return false;const [expires,nonce,sig,...extra]=token.split('.');
 if(extra.length||!/^\d+$/.test(expires)||!nonce||!sig||Number(expires)<=Date.now()||Number(expires)>Date.now()+28800000)return false;
 return equal(sig,await signature(env.PORTAL_ACCESS_TOKEN,expires+'.'+nonce));
}
const cookie=(value:string,maxAge=28800)=>`${sessionName}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
function integer(raw:string|null,fallback:number,max:number){const n=raw===null?fallback:Number(raw);if(!Number.isInteger(n)||n<0||n>max)throw new Error('INVALID_QUERY');return n;}
function utc(raw:string|null){if(!raw)return undefined;if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(raw)||!Number.isFinite(Date.parse(raw))||Date.parse(raw)>Date.now()+60000)throw Error('INVALID_TIME');return new Date(raw).toISOString();}
const accountFields=['platform','type','broker','currency','currencyDigits','server','balance','equity','margin','freeMargin','leverage','marginLevel','tradeAllowed','investorMode','marginMode','name','login','credit'];
const billFields=['_id','type','startDate','endDate','dueDate','cost','status','paidFromBalance','subtotal','amountRefunded','taxPercent','taxType','invoiceId'];
function bill(value:any){if(!value||typeof value!=='object')throw new PortalUpstreamError(502,'billing','INVALID_RESPONSE');return {...pick(value,billFields),teamName:value.team?.name,...Array.isArray(value.details)?{details:value.details.map((d:any)=>pick(d,['_id','type','rate','unit','volume','description']))}:{}};}
function failure(error:unknown){
 if(error instanceof PortalUpstreamError){const code=error.code,status=error.status===202?202:error.status===429?429:code==='IDENTITY_MISMATCH'?409:error.status===404?404:502;
 const message=code==='FEATURE_DISABLED'?'该账户尚未启用 MetaStats，请在 MetaApi 账户功能中启用后重试':code==='IDENTITY_MISMATCH'?'账户身份与配置不一致，已停止读取':code==='UPSTREAM_TIMEOUT'?'上游读取超时，请稍后手动重试':error.status===429?'上游请求频率受限，请稍后重试':error.status===403?'上游拒绝访问，请检查账户功能及 Token 权限':error.status===202?'上游正在准备数据，请稍后重试':error.status===404?'上游暂未提供该数据':`上游读取失败（HTTP ${error.status}）`;
 return {ok:false,code,message,upstreamStatus:error.status,retryAfterMs:error.retryAfterMs,status};}
 return {ok:false,code:'INVALID_QUERY',message:'查询参数无效，请检查来源、时间和数量',status:400};
}
async function settled(read:()=>Promise<any>){try{return {ok:true,data:await read()};}catch(e){const {status,...error}=failure(e);return error;}}
const timeframes=new Set(['1m','2m','3m','4m','5m','6m','10m','12m','15m','20m','30m','1h','2h','3h','4h','6h','8h','12h','1d','1w','1mn']);
// All upstream requests are fixed, read-only methods. Account identifiers and
// MetaApi credentials are resolved only from the existing server registry.
export async function portal(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url),path=url.pathname.slice('/api/portal'.length),q=url.searchParams;
 if(request.headers.get('Sec-Fetch-Site')==='cross-site')return reply({error:'不允许跨站访问'},403);
 if(request.method==='POST'&&request.headers.get('Origin')!==url.origin)return reply({error:'请求来源无效'},403);
 if(path==='/session'){
  if(request.method==='GET')return reply({authenticated:await authorized(request,env),configured:Boolean(env.PORTAL_ACCESS_TOKEN),publicRead:env.PORTAL_PUBLIC_READ==='true'});
  if(request.method==='DELETE')return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
  if(request.method!=='POST')return reply({error:'Method not allowed'},405);
  if(!env.PORTAL_ACCESS_TOKEN)return reply({error:'尚未配置访问口令'},503);
  const body=await request.text();if(body.length>1024)return reply({error:'口令无效'},401);
  let token;try{token=JSON.parse(body).token;}catch{return reply({error:'口令无效'},401);}
  if(typeof token!=='string'||!await equal(token,env.PORTAL_ACCESS_TOKEN))return reply({error:'口令无效'},401);
  const message=String(Date.now()+28800000)+'.'+crypto.randomUUID();return reply({authenticated:true},200,{'Set-Cookie':cookie(message+'.'+await signature(env.PORTAL_ACCESS_TOKEN,message))});
 }
 if(!await authorized(request,env))return reply({error:'请先登录账户工作台',code:'LOGIN_REQUIRED'},401);
 if(request.method!=='GET')return reply({error:'仅支持查询'},405);
 if(path==='/alerts/replay'){
  const room=env.ALERTS.get(env.ALERTS.idFromName('monitor'));
  const r=await room.fetch('https://alerts/replay?'+q);return new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}});
 }
 if(path==='/alerts'){
  const r=await env.ALERTS.get(env.ALERTS.idFromName('monitor')).fetch('https://alerts/status');return new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}});
 }
 const configured=(JSON.parse(env.SOURCES) as {id:string;name:string}[]).filter(s=>METAAPI_SOURCES.includes(s.id as any)&&(usesMetaRpc(env,s.id)?rpcTerminal(env,s.id)?.id:providerSettings(env,s.id).METAAPI_ACCOUNT_ID));
 if(path==='/sources')return reply({sources:configured});
 try{
  const source=q.get('source')??configured[0]?.id;if(!configured.some(s=>s.id===source))return reply({error:'请选择已配置的 MT5 来源'},400);
  const legacyClient=()=>new PortalClient(env,source!);
  if(path==='/accounts'){
   const selected=q.get('source'),accounts=await Promise.all(configured.filter(s=>!selected||s.id===selected).map(async s=>({source:s.id,name:s.name,...await settled(async()=>{
    const c=new PortalClient(env,s.id);const [info,provision]=await Promise.all([c.identity(),c.account()]);return {information:pick(info,accountFields),hosting:pick(provision,['state','connectionStatus','region','type','version','reliability','resourceSlots','quoteStreamingIntervalInSeconds','metastatsApiEnabled','historicalDataApiEnabled']),checkedAt:new Date().toISOString()};
   })})));return reply({accounts,checkedAt:new Date().toISOString()});
  }
  if(path==='/symbols'){
   const response=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/?'+new URLSearchParams({source:source!,allowed:JSON.stringify([source]),q:(q.get('q')??'').slice(0,100),limit:'200',offset:'0'}));
   const data=await response.json() as any;return reply({total:data.total,rows:data.rows.map((r:any)=>pick(r,['symbol','name','digits','point']))});
  }
  if(path==='/metrics'||path==='/trades'||path==='/open-trades'){
   const client=legacyClient(),identity=await client.identity();
   if(path==='/metrics'){const data=await client.metrics(q.get('includeOpen')==='true');if(!data?.metrics||typeof data.metrics!=='object')throw new PortalUpstreamError(502,'metrics','INVALID_RESPONSE');return reply({source,currency:identity.currency,metrics:data.metrics,checkedAt:new Date().toISOString(),scope:'all-history',timeZone:'broker'});}
   if(path==='/open-trades'){const data=await client.openTrades();return reply({source,rows:data.openTrades??[],timeZone:'broker',checkedAt:new Date().toISOString()});}
   const start=q.get('start')??'',end=q.get('end')??'',format=/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/;
   if(!format.test(start)||!format.test(end)||start>=end||!Number.isFinite(Date.parse(start.replace(' ','T')+'Z'))||!Number.isFinite(Date.parse(end.replace(' ','T')+'Z'))||Date.parse(end.replace(' ','T')+'Z')-Date.parse(start.replace(' ','T')+'Z')>366*86400000)throw Error('INVALID_TIME');
   const offset=integer(q.get('offset'),0,1000000),limit=integer(q.get('limit'),100,1000);if(!limit)throw Error('INVALID_QUERY');const data=await client.trades(start,end,offset,limit);if(!Array.isArray(data.trades))throw new PortalUpstreamError(502,'trades','INVALID_RESPONSE');
   return reply({source,rows:data.trades,offset,limit,hasMore:data.trades.length===limit,timeZone:'broker',checkedAt:new Date().toISOString()});
  }
  if(path==='/history'){
   const symbol=q.get('symbol')??'',kind=q.get('kind')??'candles',timeframe=q.get('timeframe')??'1m',start=utc(q.get('startTime')),limit=integer(q.get('limit'),100,1000),offset=integer(q.get('offset'),0,1000000);
   if(!symbol||symbol.length>128||!['ticks','candles'].includes(kind)||!timeframes.has(timeframe)||!limit)throw Error('INVALID_QUERY');
   const lookup=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/lookup?'+new URLSearchParams({source:source!,symbol}));if(!lookup.ok)return reply({error:'该来源的合约目录中没有此原生代码'},400);
   let data:any[];
   if(usesMetaRpc(env,source!)){
    if(kind==='ticks')return reply({error:'MetaRPC 未提供历史逐笔 Tick 回补接口，可查询历史 K 线'},422);
    data=await new MetaRpcClient(env,source!).candles(symbol,timeframe,start,limit);
   }else{const client=legacyClient();await client.identity();data=await client.history(symbol,kind,timeframe,start,offset,limit);}if(!Array.isArray(data)||data.some(r=>r.symbol!==symbol||!Number.isFinite(Date.parse(r.time))))throw new PortalUpstreamError(502,'history','INVALID_RESPONSE');
   const rows=data.map(r=>pick(r,kind==='ticks'?['symbol','time','brokerTime','bid','ask','last','volume','side']:['symbol','time','brokerTime','timeframe','open','high','low','close','tickVolume','spread','volume','endTime','state']));
   let next=null;if(rows.length===limit){const times=rows.map(r=>r.time as string);if(kind==='candles')next={startTime:new Date(Math.min(...times.map(t=>Date.parse(t)))-1).toISOString()};else{const last=times.reduce((a,b)=>Date.parse(a)>Date.parse(b)?a:b);next={startTime:last,offset:(start&&Date.parse(start)===Date.parse(last)?offset:0)+times.filter(t=>Date.parse(t)===Date.parse(last)).length};}}
   return reply({source,symbol,kind,timeframe,rows,next,limit,timeZone:'UTC',direction:kind==='ticks'?'forward':'backward',checkedAt:new Date().toISOString()});
  }
  if(path==='/billing'){const client=legacyClient();
   const offset=integer(q.get('offset'),0,1000000),limit=integer(q.get('limit'),20,100);if(!limit)throw Error('INVALID_QUERY');
   const [balance,statuses,pending,bills]=await Promise.all([
    settled(async()=>pick(await client.billing('/balance'),['amount','trialAmount','advanceAmount','availableAdvanceAmount','bonusBalanceAmount','frozenBonusBalanceAmount','totalAvailableAmount'])),
    settled(async()=>{const data=await client.billing('/billing-statuses');if(!Array.isArray(data))throw new PortalUpstreamError(502,'billing','INVALID_RESPONSE');return data.map(d=>({...pick(d,['accessTerminated','accessDeadline','amountPastDue','planId','thresholdCost','lastBilledAt']),teamName:d.team?.name}));}),
    settled(async()=>bill(await client.billing('/bills/pending'))),
    settled(async()=>{const data=await client.billing(`/bills?offset=${offset}&limit=${limit}`);const rows=data.bills??data.items;if(!Array.isArray(rows)||!Number.isFinite(data.count))throw new PortalUpstreamError(502,'billing','INVALID_RESPONSE');return {count:data.count,rows:rows.map(bill)};})
   ]);return reply({balance,statuses,pending,bills,offset,limit,currency:'USD',checkedAt:new Date().toISOString()});
  }
  if(path==='/bill'){const client=legacyClient();const id=q.get('id')??'';if(!/^[a-zA-Z0-9-]{1,100}$/.test(id))throw Error('INVALID_QUERY');return reply({bill:bill(await client.billing('/bills/'+id)),currency:'USD',checkedAt:new Date().toISOString()});}
  return reply({error:'Not found'},404);
 }catch(e){const {status,...data}=failure(e);return reply(data,status);}
}
