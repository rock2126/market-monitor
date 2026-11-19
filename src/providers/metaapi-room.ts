import {MetaRpcClient,usesMetaRpc,rpcTerminal} from './metarpc';
import {activeMetaApiSource,providerSettings,providerObjectName,providerCatalogName,providerUrl,providerSetupRequired,visibleMetaApiStreamState} from './metaapi-settings';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../env';
import {parseTick} from '../model';
import {validateContracts} from '../contracts';
import {MetaApiClient,MetaApiError} from './metaapi-client';
import {metaApiMappings,metaApiConnectionState,normalizeMetaApiContract,normalizeMetaApiPrice,resolveMetaApiSymbols,type MetaApiSpecification} from './metaapi-model';
interface State {
 source?:string; enabled:boolean; stoppedByUser?:boolean; phase:string; message:string; lastQuoteAt?:number; lastPollAt?:number; lastContractAt?:number;
 checkedIdentityAt?:number; lastSpecAt?:number; catalogEnsureAt?:number; lastSyncAttemptAt?:number; failures:number; accountKey?:string; symbolErrors?:Record<string,string>; syncError?:string;catalogCount?:number;
}
interface Sync {id:string;lease:string;full:boolean;total:number;completed:number;initialized?:boolean}
interface CatalogImport {id:string;lease:string;total:number;completed:number;updatedAt:number}
interface Job {id:string;source:string;symbols:string[];status:string;offline?:boolean}
export class MetaApiRoom extends DurableObject<Env>{
 protected catalogOnly=false;
 private quoteCache?:MetaApiSpecification[];
 private state:State={enabled:false,phase:'unconfigured',message:'等待 MetaApi 配置',failures:0};
 constructor(ctx:DurableObjectState,env:Env){
  super(ctx,env);
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS specifications (symbol TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS staging (symbol TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS sync_queue (position INTEGER PRIMARY KEY, symbol TEXT NOT NULL)');
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS import_specifications (symbol TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  ctx.blockConcurrencyWhile(async()=>{this.state=await ctx.storage.get<State>('state')??this.state;});
 }
 private get source(){return this.state.source??'exness';}
 private get settings(){return providerSettings(this.env,this.source);}
 private get rpc(){return usesMetaRpc(this.env,this.source);}
 private get terminal(){return rpcTerminal(this.env,this.source);}
 private client(){return this.rpc?new MetaRpcClient(this.env,this.source):new MetaApiClient(this.settings.METAAPI_TOKEN!,this.settings.METAAPI_ACCOUNT_ID!,this.settings.METAAPI_REGION!,this.settings.METAAPI_DOMAIN!);}
 private ready(){if(this.rpc)return Boolean(this.env.METARPC_API_KEY&&this.terminal?.id);return Boolean(this.settings.METAAPI_TOKEN&&this.settings.METAAPI_ACCOUNT_ID&&this.settings.METAAPI_REGION&&this.settings.METAAPI_DOMAIN&&this.settings.METAAPI_EXPECTED_LOGIN&&this.settings.METAAPI_EXPECTED_SERVER);}
 private store(){return this.ctx.storage.put('state',this.state);}
 private contracts(){return this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all'));}
 private catalog(){return this.env.METAAPI_CATALOG.get(this.env.METAAPI_CATALOG.idFromName(providerCatalogName(this.env,this.source)));}
 private async jobCall(path:string,data?:unknown){
  const r=await this.contracts().fetch('https://contracts'+path,data?{method:'POST',body:JSON.stringify(data)}:undefined);
  if(!r.ok)throw new Error(`同步任务 ${path}: HTTP ${r.status}`);
  return r.json() as Promise<{jobs:Job[];job:Job}>;
 }
 private specifications(){return this.catalogOnly?[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM specifications')].map(r=>JSON.parse(r.payload) as MetaApiSpecification):this.quoteSpecifications();}
 private quoteSpecifications(){return this.quoteCache??=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM specifications WHERE symbol IN (SELECT value FROM json_each(?))',JSON.stringify(Object.values(metaApiMappings(this.source)).flatMap(m=>m.candidates)))].map(r=>JSON.parse(r.payload) as MetaApiSpecification);}
 private detailLoads=new Map<string,Promise<Awaited<ReturnType<MetaRpcClient['contractDetails']>>>>();
 private marginLoads=new Map<string,ReturnType<MetaRpcClient['oneLotMargin']>>();
 private async marginEstimate(symbol:string){
  let calculation=this.marginLoads.get(symbol);
  if(!calculation){
   calculation=new MetaRpcClient(this.env,this.source).oneLotMargin(symbol).finally(()=>this.marginLoads.delete(symbol));
   this.marginLoads.set(symbol,calculation);
  }
  try{return Response.json(await calculation);}
  catch{return Response.json({error:'无法读取已连接的账户或品种报价，请稍后重新试算'},{status:502});}
 }
 private async details(symbol:string,estimateMargin:boolean){
  if(!symbol||symbol.length>128)return Response.json({error:'请选择有效品种'},{status:400});
  // Catalog rooms are isolated by terminal id. Only query a published native symbol.
  const row=await this.contracts().fetch('https://contracts/lookup?'+new URLSearchParams({source:this.source,symbol}));
  if(!row.ok)return row;
  const contract=await row.json() as {updatedAt:number};
  if(estimateMargin)return this.marginEstimate(symbol);
  type Detail=Awaited<ReturnType<MetaRpcClient['contractDetails']>>;
  const key='detail:'+symbol,revision=contract.updatedAt;
  const cached=await this.ctx.storage.get<{revision:number;expires:number;data:Detail}>(key);
  if(cached&&cached.revision===revision&&cached.expires>Date.now())return Response.json(cached.data);
  const inflight=key+':'+revision;
  let load=this.detailLoads.get(inflight);
  if(!load){
   load=new MetaRpcClient(this.env,this.source).contractDetails(symbol).then(async data=>{
    await this.ctx.storage.put(key,{revision,expires:Date.now()+(data.warnings.length?15000:3600000),data});
    return data;
   }).finally(()=>this.detailLoads.delete(inflight));
   this.detailLoads.set(inflight,load);
  }
  try{return Response.json(await load);}catch{return Response.json({error:'MetaRPC 合约详情暂时无法读取，请稍后重试'},{status:502});}
 }
 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url),path=url.pathname,source=url.searchParams.get('source')??this.source;
  if(!activeMetaApiSource(this.env,source))return new Response('Invalid provider',{status:400});
  if(this.state.source&&this.state.source!==source)return new Response('Provider identity changed',{status:409});
  if(!this.state.source){this.state.source=source;await this.store();}
  if((path==='/contract-detail'||path==='/contract-margin')&&request.method==='GET'&&this.catalogOnly&&this.rpc)return this.details(url.searchParams.get('symbol')??'',path==='/contract-margin');
  if(path==='/import'&&request.method==='POST'&&this.catalogOnly){
   if(!this.ready())return Response.json({error:'Provider is not configured'},{status:503});
   const data=await request.json() as {operation:string;total?:number;id?:string;offset?:number;specifications?:MetaApiSpecification[]};
   if(data.operation==='begin'){
    if(!Number.isInteger(data.total)||data.total!<1||data.total!>20000)return Response.json({error:'Invalid catalog size'},{status:400});
    const client=this.client();
    const identity=await client.accountInformation();
    if(String(identity.login)!==(this.terminal?.login??this.settings.METAAPI_EXPECTED_LOGIN)||identity.server!==(this.terminal?.server??this.settings.METAAPI_EXPECTED_SERVER))return Response.json({error:'Terminal identity mismatch'},{status:409});
    const {id}=await this.jobCall('/sync',{sources:[this.source],symbols:[]}) as unknown as {id:string};
    const {job}=await this.jobCall('/claim',{source:this.source,id}) as unknown as {job:{lease:string}};
    this.ctx.storage.sql.exec('DELETE FROM import_specifications');
    const pending:CatalogImport={id,lease:job.lease,total:data.total!,completed:0,updatedAt:Date.now()};
    await this.ctx.storage.put('import',pending);return Response.json({id,total:pending.total,completed:0});
   }
   const pending=await this.ctx.storage.get<CatalogImport>('import');
   if(!pending||pending.id!==data.id)return Response.json({error:'Import ownership changed'},{status:409});
   if(data.operation==='status')return Response.json({id:pending.id,completed:pending.completed,total:pending.total});
   if(data.operation==='batch'){
    if(data.offset!==pending.completed||!Array.isArray(data.specifications)||!data.specifications.length||data.specifications.length>500||pending.completed+data.specifications.length>pending.total)return Response.json({error:'Invalid import batch'},{status:409});
    const contracts=validateContracts(data.specifications.map(s=>normalizeMetaApiContract(s,this.source)),this.source);
    // Stage remotely first; retrying the same batch remains safe if the caller disconnects.
    const staged=await this.contracts().fetch('https://contracts/stage',{method:'POST',body:JSON.stringify({source:this.source,id:pending.id,lease:pending.lease,contracts})});
    if(!staged.ok)return staged;
    if((await staged.json() as {accepted?:number}).accepted!==contracts.length)throw new Error('合约暂存未确认');
    this.ctx.storage.transactionSync(()=>{for(const spec of data.specifications!)this.ctx.storage.sql.exec('INSERT OR REPLACE INTO import_specifications VALUES(?,?)',spec.symbol,JSON.stringify(spec));});
    pending.completed+=contracts.length;pending.updatedAt=Date.now();await this.ctx.storage.put('import',pending);
    await this.jobCall('/progress',{source:this.source,id:pending.id,lease:pending.lease,completed:pending.completed,total:pending.total});
    return Response.json({id:pending.id,completed:pending.completed,total:pending.total});
   }
   if(data.operation!=='complete'||pending.completed!==pending.total)return Response.json({error:'Incomplete import'},{status:409});
   const count=[...this.ctx.storage.sql.exec<{n:number}>('SELECT count(*) as n FROM import_specifications')][0].n;
   if(count!==pending.total)return Response.json({error:'Duplicate or missing native symbols'},{status:409});
   const committed=await this.contracts().fetch('https://contracts/commit-staged',{method:'POST',body:JSON.stringify({source:this.source,id:pending.id,lease:pending.lease,total:pending.total})});
   if(!committed.ok)return committed;
   if((await committed.json() as {accepted?:number}).accepted!==pending.total)throw new Error('合约发布未确认');
   this.ctx.storage.transactionSync(()=>{this.ctx.storage.sql.exec('DELETE FROM specifications');this.ctx.storage.sql.exec('INSERT INTO specifications SELECT symbol,payload FROM import_specifications');this.ctx.storage.sql.exec('DELETE FROM import_specifications');this.ctx.storage.sql.exec('DELETE FROM staging');this.ctx.storage.sql.exec('DELETE FROM sync_queue');});
   this.state.accountKey=this.terminal?.id??this.settings.METAAPI_ACCOUNT_ID!;this.state.lastContractAt=Date.now();this.state.catalogCount=count;this.state.syncError=undefined;this.quoteCache=undefined;
   await this.ctx.storage.delete('sync');await this.ctx.storage.delete('import');await this.store();return Response.json({accepted:count});
  }
  if(path==='/status'){const {accountKey,...publicState}=this.state;
   if(this.catalogOnly&&this.state.catalogCount===undefined){this.state.catalogCount=[...this.ctx.storage.sql.exec<{n:number}>('SELECT count(*) as n FROM specifications')][0].n;await this.store();}
   const catalog=this.catalogOnly?null:await(await this.catalog().fetch(providerUrl('/status',this.source))).json() as State|null;
   const stream=!this.catalogOnly&&this.env.METAAPI_STREAMING==='true'?await(await this.env.METAAPI_STREAM.get(this.env.METAAPI_STREAM.idFromName(providerObjectName(this.env,this.source))).fetch('https://stream/status?'+new URLSearchParams({source:this.source}))).json() as Record<string,unknown>:null;
   return Response.json({source:this.source,transport:this.rpc?'MetaRPC':'MetaApi REST',configured:this.ready(),setupRequired:this.ready()?undefined:providerSetupRequired(this.env,this.source),...publicState,
   mappingCandidates:Object.fromEntries(Object.entries(metaApiMappings(this.source)).map(([key,value])=>[key,value.candidates])),
   catalogCount:this.catalogOnly?this.state.catalogCount:catalog?.catalogCount??0,
   ...(!this.catalogOnly?{lastContractAt:catalog?.lastContractAt,syncError:catalog?.syncError,contractSync:{enabled:catalog?.enabled,phase:catalog?.phase,message:catalog?.message}}:{}),
   symbols:Object.fromEntries(Object.entries(resolveMetaApiSymbols(this.quoteSpecifications(),metaApiMappings(this.source))).map(([k,v])=>[k,v.symbol])),
   ...(stream?{...visibleMetaApiStreamState(this.state,stream),configured:this.ready(),enabled:this.state.enabled,stoppedByUser:this.state.stoppedByUser,lastControlAt:this.state.lastPollAt}:{}),
   },{headers:{'Cache-Control':'no-store'}});}
  if(['/stop','/reset'].includes(path)&&request.method==='POST'){
   this.state={...this.state,enabled:false,stoppedByUser:true,phase:'stopped',message:'已停止读取'};
   if(!this.catalogOnly)await this.catalog().fetch(providerUrl(path,this.source),{method:'POST'});
   if(!this.catalogOnly&&this.env.METAAPI_STREAMING==='true')await this.env.METAAPI_STREAM.get(this.env.METAAPI_STREAM.idFromName(providerObjectName(this.env,this.source))).fetch('https://stream'+path+'?'+new URLSearchParams({source:this.source}),{method:'POST'});
   if(path==='/reset'){
    for(const table of ['specifications','staging','sync_queue','import_specifications'])this.ctx.storage.sql.exec(`DELETE FROM ${table}`);
    await this.ctx.storage.delete(['sync','import']);this.quoteCache=undefined;
    this.state={source:this.source,enabled:false,stoppedByUser:true,phase:'stopped',message:'等待新账户真实合约与行情',failures:0,catalogCount:0};
   }
   await this.ctx.storage.deleteAlarm();await this.store();return Response.json({ok:true});
  }
  if(['/ensure','/start'].includes(path)&&request.method==='POST'){
   if(!this.ready())return Response.json({error:'缺少 MetaApi Token 或托管账户配置'},{status:503});
   if(path==='/ensure'&&this.state.stoppedByUser)return Response.json({enabled:false});
   if(!this.state.enabled){this.state.phase='connecting';this.state.message='正在连接 MetaApi';this.state.checkedIdentityAt=undefined;}
   this.state.enabled=true;this.state.stoppedByUser=false;
   if(!this.catalogOnly)await this.catalog().fetch(providerUrl(path,this.source),{method:'POST'});
   // An explicit restart must also recover an alarm delayed by a previous outage.
   await this.store();if(path==='/start'||await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1);
   return Response.json({enabled:true});
  }
  return new Response('Not found',{status:404});
 }
 async alarm(){
  if(!activeMetaApiSource(this.env,this.source)){
   this.state.enabled=false;this.state.phase='stopped';this.state.message='来源已移除';
   await this.ctx.storage.deleteAlarm();await this.store();return;
  }
  if(!this.state.enabled||!this.ready())return;
  const interval=!this.catalogOnly&&this.env.METAAPI_STREAMING==='true'?30000:Math.min(30000,Math.max(1000,Number(this.env.METAAPI_POLL_MS)||2500));
  let delay=interval;
  try{
   const client=this.client();
   const accountKey=this.terminal?.id??this.settings.METAAPI_ACCOUNT_ID!;
   if(this.state.accountKey!==accountKey){
    this.ctx.storage.sql.exec('DELETE FROM specifications');this.ctx.storage.sql.exec('DELETE FROM staging');this.ctx.storage.sql.exec('DELETE FROM sync_queue');
    await this.ctx.storage.delete('sync');this.state.accountKey=accountKey;this.state.checkedIdentityAt=undefined;this.state.lastContractAt=undefined;this.state.lastSpecAt=undefined;
    this.quoteCache=undefined;this.state.catalogCount=0;
   }
   if(!this.state.checkedIdentityAt||Date.now()-this.state.checkedIdentityAt>60000){
    const account=await client.account();
    if(String(account.login)!==(this.terminal?.login??this.settings.METAAPI_EXPECTED_LOGIN)||account.server!==(this.terminal?.server??this.settings.METAAPI_EXPECTED_SERVER))throw new Error('MetaApi 托管账户身份不匹配');
    if(account.state!=='DEPLOYED'||account.connectionStatus!=='CONNECTED'){
     Object.assign(this.state,metaApiConnectionState(account));
     delay=account.state==='UNDEPLOYED'?30000:5000;return;
    }
    const identity=await client.accountInformation();
    if(String(identity.login)!==(this.terminal?.login??this.settings.METAAPI_EXPECTED_LOGIN)||identity.server!==(this.terminal?.server??this.settings.METAAPI_EXPECTED_SERVER))throw new Error('MetaApi 终端账户身份不匹配');
    this.state.checkedIdentityAt=Date.now();
   }
   if(this.catalogOnly){
    const pending=await this.ctx.storage.get<CatalogImport>('import');
    if(pending&&Date.now()-pending.updatedAt<600000)return;
    if(pending){await this.ctx.storage.delete('import');await this.jobCall('/progress',{source:this.source,id:pending.id,lease:pending.lease,error:'目录导入中断，请重新同步'});}
    await this.syncChunk(client);if(this.rpc)delay=(await this.ctx.storage.get('sync'))?1000:30000;this.state.phase=this.state.syncError?'partial':'connected';this.state.message=this.state.syncError??'合约同步后台运行中';return;
   }
   // Independent object/alarm: slow catalog requests cannot delay the next quote poll.
   if(!this.state.catalogEnsureAt||Date.now()-this.state.catalogEnsureAt>60000){
    await this.catalog().fetch(providerUrl('/ensure',this.source),{method:'POST'});this.state.catalogEnsureAt=Date.now();
   }
   if(!this.state.enabled)return;
   let specs=this.specifications();
   // Quote collection can start before a complete contract catalog is synchronized.
   if(!this.rpc&&Object.keys(metaApiMappings(this.source)).length&&(!specs.length||!this.state.lastSpecAt||Date.now()-this.state.lastSpecAt>3600000)){
    const natives=await client.symbols();
    for(const mapping of Object.values(metaApiMappings(this.source))){
     for(const native of mapping.candidates){
      if(!natives.includes(native))continue;
      const spec=await client.specification(native);
      if(spec.baseCurrency===mapping.baseCurrency&&spec.profitCurrency===mapping.quoteCurrency){
       this.ctx.storage.sql.exec('INSERT OR REPLACE INTO specifications VALUES(?,?)',spec.symbol,JSON.stringify(spec));break;
      }
     }
    }
    this.quoteCache=undefined;specs=this.specifications();this.state.lastSpecAt=Date.now();
   }
   const mapped=resolveMetaApiSymbols(specs,metaApiMappings(this.source)),symbolErrors:Record<string,string>={};
   if(this.env.METAAPI_STREAMING==='true'){
    for(const [symbol,spec] of Object.entries(mapped)){
     const response=await this.env.METAAPI_STREAM.get(this.env.METAAPI_STREAM.idFromName(providerObjectName(this.env,this.source))).fetch('https://stream/watch?'+new URLSearchParams({source:this.source}),{method:'POST',body:JSON.stringify({symbol,nativeSymbol:spec.symbol,comparison:true,permanent:true})});
     if(!response.ok)symbolErrors[symbol]='实时订阅启动失败';
    }
    this.state.phase='connected';this.state.message='实时行情订阅已启动';this.state.symbolErrors=symbolErrors;this.state.lastPollAt=Date.now();return;
   }
   const prices=await Promise.allSettled(Object.entries(mapped).map(async([canonical,spec])=>{
    try{
     const raw=await client.price(spec.symbol),tick=normalizeMetaApiPrice(raw,spec,canonical,Date.now(),this.source);
     if(!this.state.enabled)return;
     // Closed markets may return an older last quote. Retain the existing snapshot; don't rewrite its timestamp.
     if(Date.now()-tick.time>86400000)return;
     const checked=parseTick({...tick,latencyMs:undefined},[this.source],this.env.SYMBOLS.split(',').map(s=>s.trim()));
     const r=await this.env.QUOTES.get(this.env.QUOTES.idFromName(canonical)).fetch('https://room/',{method:'POST',body:JSON.stringify([checked])});
     if(!r.ok)throw new Error(`行情存储 HTTP ${r.status}`);
     this.state.lastQuoteAt=Math.max(this.state.lastQuoteAt??0,tick.time);
    }catch(error){
     if(error instanceof MetaApiError&&[401,403,429].includes(error.status))throw error;
     symbolErrors[canonical]=error instanceof Error?error.message:'读取报价失败';
    }
   }));
   for(const result of prices)if(result.status==='rejected')throw result.reason;
   this.state.symbolErrors=symbolErrors;
   this.state.phase=!Object.keys(mapped).length||Object.keys(symbolErrors).length?'partial':'connected';
   this.state.message=Object.keys(mapped).length?'账户行情服务已连接':'账户已连接，等待合约目录';
   this.state.lastPollAt=Date.now();this.state.failures=0;
  }catch(error){
   this.state.failures++;this.state.phase='error';this.state.message=error instanceof Error?error.message:'MetaApi 读取失败';
   delay=Math.min(60000,interval*2**Math.min(6,this.state.failures));
   if(error instanceof MetaApiError)delay=Math.max(delay,Math.min(error.retryAfterMs,300000));
   // Never expose or persist upstream response bodies, which can contain account details.
  }finally{
   if(!this.state.enabled){this.state.phase='stopped';this.state.message='已停止读取';}
   await this.store();if(this.state.enabled)await this.ctx.storage.setAlarm(Date.now()+delay);
  }
 }
 private async syncChunk(client:MetaApiClient|MetaRpcClient){
  let jobs=(await this.jobCall('/jobs')).jobs;
  let job=jobs.find(j=>j.source===this.source);
  let sync=await this.ctx.storage.get<Sync>('sync');
  if(sync&&job?.id!==sync.id){await this.ctx.storage.delete('sync');sync=undefined;}
  if(!sync&&(!job||['completed','failed'].includes(job.status))&&(!this.state.lastContractAt||Date.now()-this.state.lastContractAt>3600000)&&(!this.state.lastSyncAttemptAt||Date.now()-this.state.lastSyncAttemptAt>60000)){
   this.state.lastSyncAttemptAt=Date.now();await this.jobCall('/sync',{sources:[this.source],symbols:[]});jobs=(await this.jobCall('/jobs')).jobs;job=jobs.find(j=>j.source===this.source);
  }
  if(!sync&&job&&(job.status==='queued'||job.status==='running'&&job.offline)){
   const claimed=await this.jobCall('/claim',{source:this.source,id:job.id}) as unknown as {job:{lease:string}};
   sync={id:job.id,lease:claimed.job.lease,full:!job.symbols.length,total:0,completed:0};
   // Save ownership before an external call, so crashes can recover the lease.
    await this.ctx.storage.put('sync',sync);
  }
  if(!sync)return;
  try{
   if(!sync.initialized){
    const all=await client.symbols();
    if(!Array.isArray(all)||all.length>20000||!all.every(s=>typeof s==='string'&&s.length>0&&s.length<=128)||new Set(all).size!==all.length)throw new Error('MetaApi 返回无效品种目录');
    const selected=sync.full?all:all.filter(s=>job!.symbols.includes(s));sync.total=selected.length;sync.completed=0;
    this.ctx.storage.transactionSync(()=>{
     this.ctx.storage.sql.exec('DELETE FROM sync_queue');this.ctx.storage.sql.exec('DELETE FROM staging');
     selected.forEach((s,i)=>this.ctx.storage.sql.exec('INSERT INTO sync_queue VALUES(?,?)',i,s));
    });
    sync.initialized=true;await this.ctx.storage.put('sync',sync);
   }
   if(client instanceof MetaRpcClient && sync.full && sync.completed<sync.total){
    const size=100;
    const rows=await client.page(1+Math.floor(sync.completed/size),size);
    if(!rows.length||rows.length!==Math.min(size,sync.total-sync.completed))throw Error('MetaRPC 合约分页数量不一致');
    const expected=new Set([...this.ctx.storage.sql.exec<{symbol:string}>('SELECT symbol FROM sync_queue')].map(r=>r.symbol));
    if(rows.some(row=>!expected.has(row.symbol)))throw Error('MetaRPC 品种目录已变化');
    if((await this.ctx.storage.get<Sync>('sync'))?.id!==sync.id)return;
    this.ctx.storage.transactionSync(()=>{for(const row of rows)this.ctx.storage.sql.exec('INSERT OR REPLACE INTO staging VALUES(?,?)',row.symbol,JSON.stringify(row));});
    sync.completed+=rows.length;await this.ctx.storage.put('sync',sync);
   }else{
   const queue=[...this.ctx.storage.sql.exec<{symbol:string}>('SELECT symbol FROM sync_queue WHERE position>=? ORDER BY position LIMIT 8',sync.completed)];
   for(let offset=0;offset<queue.length;offset+=4){
    await this.jobCall('/progress',{source:this.source,id:sync.id,lease:sync.lease,completed:sync.completed,total:sync.total});
    const batch=queue.slice(offset,offset+4);
    const results=await Promise.allSettled(batch.map(async({symbol})=>{
     const spec=await client.specification(symbol);
     if(spec.symbol!==symbol)throw new Error('MetaApi 合约标识不匹配');
     normalizeMetaApiContract(spec);return spec;
    }));
    if(await this.ctx.storage.get('import')||(await this.ctx.storage.get<Sync>('sync'))?.id!==sync.id)return;
    for(const result of results){
     if(result.status==='rejected')throw result.reason;
     const spec=result.value;
     this.ctx.storage.sql.exec('INSERT OR REPLACE INTO staging VALUES(?,?)',spec.symbol,JSON.stringify(spec));
     sync.completed++;await this.ctx.storage.put('sync',sync);
    }
   }
   }
   await this.jobCall('/progress',{source:this.source,id:sync.id,lease:sync.lease,completed:sync.completed,total:sync.total});
   if(sync.completed<sync.total)return;
   for(let offset=0;offset<sync.total;offset+=500){
    const specs=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM staging ORDER BY symbol LIMIT 500 OFFSET ?',offset)].map(r=>JSON.parse(r.payload) as MetaApiSpecification);
    const contracts=validateContracts(specs.map(spec=>normalizeMetaApiContract(spec,this.source)),this.source);
    const staged=await this.contracts().fetch('https://contracts/stage',{method:'POST',body:JSON.stringify({source:this.source,id:sync.id,lease:sync.lease,contracts})});
    if(!staged.ok)throw new Error(`合约暂存 HTTP ${staged.status}`);
    if((await staged.json() as {accepted?:number}).accepted!==contracts.length)throw new Error('合约暂存未确认');
   }
   const response=await this.contracts().fetch('https://contracts/commit-staged',{method:'POST',body:JSON.stringify({source:this.source,id:sync.id,lease:sync.lease,total:sync.total})});
   if(!response.ok)throw new Error(`合约存储 HTTP ${response.status}`);
   if((await response.json() as {accepted?:number}).accepted!==sync.total)throw new Error('合约发布未确认');
   this.adoptStaging(sync.full,job?.symbols??[]);
   this.state.lastContractAt=Date.now();this.state.catalogCount=[...this.ctx.storage.sql.exec<{n:number}>('SELECT count(*) as n FROM specifications')][0].n;this.quoteCache=undefined;this.state.syncError=undefined;await this.ctx.storage.delete('sync');
  }catch(error){
   if(await this.ctx.storage.get('import')||(await this.ctx.storage.get<Sync>('sync'))?.id!==sync.id)return;
   if(error instanceof MetaApiError&&([408,429].includes(error.status)||error.status>=500)||error instanceof Error&&['TimeoutError','AbortError','TypeError'].includes(error.name)){
    this.state.syncError='上游暂时不可用，保留同步进度并重试';
    await this.jobCall('/progress',{source:this.source,id:sync.id,lease:sync.lease,completed:sync.completed,total:sync.total});
    throw error;
   }
   await this.failSync(sync,error);
  }
 }
 private adoptStaging(full=true,selected:string[]=[]){
  this.ctx.storage.transactionSync(()=>{
   if(full)this.ctx.storage.sql.exec('DELETE FROM specifications');
   else this.ctx.storage.sql.exec('DELETE FROM specifications WHERE symbol IN (SELECT value FROM json_each(?))',JSON.stringify(selected));
   this.ctx.storage.sql.exec('INSERT OR REPLACE INTO specifications SELECT symbol,payload FROM staging');
   this.ctx.storage.sql.exec('DELETE FROM staging');
  });
 }
 private async failSync(sync:Sync,error:unknown){
  this.state.syncError=error instanceof Error?error.message:'合约同步失败';
  try{await this.jobCall('/progress',{source:this.source,id:sync.id,lease:sync.lease,error:this.state.syncError});}catch{/* A replaced lease must not interrupt quote collection. */}
  finally{await this.ctx.storage.delete('sync');}
 }
}
export class MetaApiCatalogRoom extends MetaApiRoom {
 protected override catalogOnly=true;
}
// Preserve controller storage while migrating the running REST collectors to the
// streaming controller class. Catalog data and quote histories remain in place.
export class MetaApiControlRoom extends MetaApiRoom {}
