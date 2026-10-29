import { DurableObject } from 'cloudflare:workers';
import {enrichContract} from './contract-attributes';
export interface Contract {source:string;symbol:string;name?:string;category?:string;[key:string]:unknown}
export function validateContracts(value: unknown, source: string): Contract[] {
 if(!Array.isArray(value)||value.length>20000)throw new Error('contracts must be an array, maximum 20000');
 const seen=new Set<string>();
 return value.map(row=>{
  if(!row||typeof row!=='object'||typeof row.symbol!=='string'||!row.symbol.trim().length||row.symbol.length>128)throw new Error('invalid contract symbol');
  if(seen.has(row.symbol))throw new Error('duplicate contract symbol');seen.add(row.symbol);
  for(const field of ['name','category','currencyBase','currencyProfit','currencyMargin','calculationMode','swapCalculationType','executionMode','swapRollover3Days'])if(row[field]!=null&&typeof row[field]!=='string')throw new Error('invalid '+field);
  for(const field of ['contractSize','digits','point','volumeMin','volumeMax','volumeStep','stopsLevel','freezeLevel','swapLong','swapShort','initialMargin','maintenanceMargin','pipSize']){
   if(row[field]!=null&&(typeof row[field]!=='number'&&typeof row[field]!=='string'||!Number.isFinite(Number(row[field]))))throw new Error('invalid '+field);
  }
  for(const field of ['contractSize','point','volumeMin','volumeMax','volumeStep'])if(row[field]!=null&&Number(row[field])<0)throw new Error('invalid '+field);
  if(row.volumeMin!=null&&row.volumeMax!=null&&Number(row.volumeMin)>Number(row.volumeMax))throw new Error('invalid volume range');
  return {...row,source};
 });
}
export class ContractRoom extends DurableObject<unknown> {
 constructor(ctx:DurableObjectState,env:unknown){super(ctx,env);ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS contracts (source TEXT NOT NULL, symbol TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(source,symbol))');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS jobs (source TEXT PRIMARY KEY, payload TEXT NOT NULL)');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS catalogs (source TEXT PRIMARY KEY, payload TEXT NOT NULL)');}
 private saveCatalog(source:string,rows:Contract[]){
  const specifications=rows.map(r=>{
   const raw=r.raw as Record<string,unknown>|undefined;
   return {symbol:r.symbol,digits:r.digits,description:r.name,path:r.category,baseCurrency:r.currencyBase,profitCurrency:r.currencyProfit,
    contractSize:r.contractSize??null,tradeMode:raw?.tradeMode,expirationTime:raw?.expirationTime??null,optionStrike:raw?.optionStrike??null};
  });
  this.ctx.storage.sql.exec('INSERT OR REPLACE INTO catalogs VALUES(?,?)',source,JSON.stringify({version:2,specifications}));
 }
 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url),sql=this.ctx.storage.sql;
  if(url.pathname==='/catalog'){
   const source=url.searchParams.get('source')??'';
   let cached=[...sql.exec<{payload:string}>('SELECT payload FROM catalogs WHERE source=?',source)][0];
   if(cached){
    const data=JSON.parse(cached.payload);
    if(data.version===2&&data.specifications.every((s:Record<string,unknown>)=>Object.hasOwn(s,'contractSize')&&Object.hasOwn(s,'expirationTime')))return new Response(cached.payload,{headers:{'Content-Type':'application/json'}});
   }
   const rows=[...sql.exec<{payload:string}>('SELECT payload FROM contracts WHERE source=? ORDER BY symbol',source)].map(r=>JSON.parse(r.payload));
   this.saveCatalog(source,rows);
   cached=[...sql.exec<{payload:string}>('SELECT payload FROM catalogs WHERE source=?',source)][0];
   return new Response(cached.payload,{headers:{'Content-Type':'application/json'}});
  }
  if(url.pathname==='/lookup'){
   const row=[...sql.exec<{payload:string}>('SELECT payload FROM contracts WHERE source=? AND symbol=?',url.searchParams.get('source')??'',url.searchParams.get('symbol')??'')][0];
   return row?Response.json(enrichContract(JSON.parse(row.payload))):Response.json({error:'Unknown native symbol'},{status:404});
  }
  if(url.pathname==='/replace'){
   const {source,contracts}=await request.json() as {source:string;contracts:Contract[]};
   this.ctx.storage.transactionSync(()=>{sql.exec('DELETE FROM contracts WHERE source=?',source);for(const row of contracts)sql.exec('INSERT INTO contracts VALUES(?,?,?)',source,row.symbol,JSON.stringify({...row,updatedAt:Date.now()}));this.saveCatalog(source,contracts);});
   return Response.json({accepted:contracts.length});
  }
  // Validate ownership and publish the snapshot in one event without yielding.
  if(url.pathname==='/commit'){
   const {source,id,lease,contracts,total}=await request.json() as {source:string;id:string;lease:string;contracts:Contract[];total:number};
   const stored=[...sql.exec<{payload:string}>('SELECT payload FROM jobs WHERE source=?',source)][0];
   const job=stored?JSON.parse(stored.payload):null;
   if(!job||job.id!==id||job.status!=='running'||!lease||job.lease!==lease)return Response.json({error:'Job ownership changed'},{status:409});
   const rows=validateContracts(contracts,source);
   if(!Number.isInteger(total)||total<0)return Response.json({error:'Invalid total'},{status:400});
   const now=Date.now();Object.assign(job,{status:'completed',completed:total,total,updatedAt:now,finishedAt:now});
   this.ctx.storage.transactionSync(()=>{
    sql.exec('DELETE FROM contracts WHERE source=?',source);
    for(const row of rows)sql.exec('INSERT INTO contracts VALUES(?,?,?)',source,row.symbol,JSON.stringify({...row,updatedAt:now}));
    this.saveCatalog(source,rows);
    sql.exec('UPDATE jobs SET payload=? WHERE source=?',JSON.stringify(job),source);
   });
   return Response.json({accepted:rows.length,job});
  }
  if(url.pathname==='/sync'){
   const {sources,symbols}=await request.json() as {sources:string[];symbols:string[]};const id=crypto.randomUUID();
   for(const source of sources)sql.exec('INSERT OR REPLACE INTO jobs VALUES(?,?)',source,JSON.stringify({id,source,symbols,status:'queued',completed:0,total:null,attempts:0,requestedAt:Date.now(),updatedAt:Date.now()}));
   return Response.json({id,queued:sources.length});
  }
  if(url.pathname==='/jobs'||url.pathname==='/status'){
   const jobs=[...sql.exec<{payload:string}>('SELECT payload FROM jobs')].map(r=>JSON.parse(r.payload));
   return Response.json({jobs:jobs.map(job=>({...job,offline:job.status==='running'&&Date.now()-job.updatedAt>60000}))},{headers:{'Cache-Control':'no-store'}});
  }
  if(['/claim','/progress','/ack'].includes(url.pathname)){
   const data=await request.json() as {source:string;id:string;lease?:string;completed?:number;total?:number;error?:string};
   const stored=[...sql.exec<{payload:string}>('SELECT payload FROM jobs WHERE source=?',data.source)][0];
   if(!stored)return Response.json({error:'Job no longer exists'},{status:409});
   const job=JSON.parse(stored.payload);
   if(job.id!==data.id)return Response.json({error:'Job superseded'},{status:409});
   if(url.pathname==='/claim'){
    if(job.status==='completed'||job.status==='failed'||(job.status==='running'&&Date.now()-job.updatedAt<60000))return Response.json({error:'Job unavailable'},{status:409});
    Object.assign(job,{status:'running',startedAt:Date.now(),lease:crypto.randomUUID(),attempts:(job.attempts??0)+1,error:null});
   }else{
    if(job.status!=='running'||!data.lease||data.lease!==job.lease)return Response.json({error:'Lease mismatch'},{status:409});
    if(data.completed!==undefined){if(!Number.isInteger(data.completed)||data.completed<0) return Response.json({error:'Invalid progress'},{status:400});job.completed=data.completed;}
    if(data.total!==undefined){if(!Number.isInteger(data.total)||data.total<0)return Response.json({error:'Invalid total'},{status:400});job.total=data.total;}
    if(data.error){job.status='failed';job.error=String(data.error).slice(0,1000);job.finishedAt=Date.now();}
    else if(url.pathname==='/ack'){job.status='completed';job.finishedAt=Date.now();}
   }
   job.updatedAt=Date.now();sql.exec('UPDATE jobs SET payload=? WHERE source=?',JSON.stringify(job),data.source);
   return Response.json({job});
  }
  const source=url.searchParams.get('source')||'',q=(url.searchParams.get('q')||'').slice(0,128).toLowerCase();
  const limit=Math.min(20000,Math.max(1,Number(url.searchParams.get('limit'))||100)),offset=Math.max(0,Number(url.searchParams.get('offset'))||0);
  const allowed=JSON.parse(url.searchParams.get('allowed')||'[]') as string[];
  const where="WHERE source IN (SELECT value FROM json_each(?)) AND (?='' OR source=?) AND (?='' OR instr(lower(symbol),?)>0 OR instr(lower(COALESCE(json_extract(payload,'$.name'),'')),?)>0)";
  const args=[JSON.stringify(allowed),source,source,q,q,q];
  const total=[...sql.exec<{n:number}>(`SELECT count(*) as n FROM contracts ${where}`,...args)][0].n;
  const rows=[...sql.exec<{payload:string}>(`SELECT payload FROM contracts ${where} ORDER BY source,symbol LIMIT ? OFFSET ?`,...args,limit,offset)].map(r=>enrichContract(JSON.parse(r.payload)));
  return Response.json({total,rows});
 }
}
