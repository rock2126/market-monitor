import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../env';
import {validateContracts,type Contract} from '../contracts';
import {LexAppClient} from './lexapp-client';
import {appContract,type AppInstrument} from './lexapp-model';
interface State {enabled:boolean;stoppedByUser?:boolean;phase:string;message:string;lastContractAt?:number;catalogCount:number;failures:number}
interface Sync {id:string;lease:string;total:number;completed:number;initialized:boolean}
export class LexAppCatalogRoom extends DurableObject<Env>{
 private generation=0;
 private state:State={enabled:false,phase:'idle',message:'等待 App 合约目录同步',catalogCount:0,failures:0};
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS app_queue (position INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS app_staging (symbol TEXT PRIMARY KEY, payload TEXT NOT NULL)');
  ctx.blockConcurrencyWhile(async()=>{this.state=await ctx.storage.get<State>('state')??this.state;});
 }
 private store(){return this.ctx.storage.put('state',this.state);}
 private contracts(){return this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all'));}
 private async job(path:string,data?:unknown):Promise<any>{
  const r=await this.contracts().fetch('https://contracts'+path,data?{method:'POST',body:JSON.stringify(data)}:undefined);
  if(!r.ok)throw Error('App catalog job HTTP '+r.status);return r.json();
 }
 async fetch(request:Request){
  const path=new URL(request.url).pathname;
  if(path==='/status')return Response.json({...this.state,configured:Boolean(this.env.LEXAPP_API_URL&&this.env.LEXAPP_WS_URL)});
  if(path==='/reset'&&request.method==='POST'){
   this.generation++;this.state={enabled:false,stoppedByUser:true,phase:'stopped',message:'旧 App 目录已清除，等待重新同步',catalogCount:0,failures:0};
   await this.ctx.storage.deleteAlarm();await this.ctx.storage.delete('sync');
   this.ctx.storage.transactionSync(()=>{this.ctx.storage.sql.exec('DELETE FROM app_queue');this.ctx.storage.sql.exec('DELETE FROM app_staging');});
   await this.store();return Response.json({ok:true});
  }
  if(path==='/stop'&&request.method==='POST'){this.generation++;this.state.enabled=false;this.state.stoppedByUser=true;this.state.phase='stopped';await this.ctx.storage.deleteAlarm();await this.store();return Response.json({ok:true});}
  if(['/ensure','/start'].includes(path)&&request.method==='POST'){
   if(path==='/ensure'&&this.state.stoppedByUser)return Response.json({enabled:false});
   new LexAppClient(this.env);this.state.enabled=true;this.state.stoppedByUser=false;await this.store();
   if(path==='/start'||await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1);
   return Response.json({enabled:true});
  }
  return new Response('Not found',{status:404});
 }
 async alarm(){
  if(!this.state.enabled)return;
  const generation=this.generation;
  let delay=5000;
  try{
   let jobs=(await this.job('/jobs')).jobs as {source:string;id:string;status:string;symbols:string[];offline?:boolean}[];
   if(generation!==this.generation||!this.state.enabled)return;
   let job=jobs.find(j=>j.source==='lexapp'),sync=await this.ctx.storage.get<Sync>('sync');
   if(sync&&sync.id!==job?.id){await this.ctx.storage.delete('sync');sync=undefined;}
   if(!sync&&(!job||['completed','failed'].includes(job.status))&&(!this.state.lastContractAt||Date.now()-this.state.lastContractAt>3600000)){
    await this.job('/sync',{sources:['lexapp'],symbols:[]});jobs=(await this.job('/jobs')).jobs;job=jobs.find(j=>j.source==='lexapp');
   }
   if(!sync&&job&&(job.status==='queued'||job.status==='running'&&job.offline)){
    const claimed=await this.job('/claim',{source:'lexapp',id:job.id});
    if(generation!==this.generation||!this.state.enabled)return;
    sync={id:job.id,lease:claimed.job.lease,total:0,completed:0,initialized:false};await this.ctx.storage.put('sync',sync);
   }
   if(!sync){delay=30000;return;}
   const client=new LexAppClient(this.env);
   if(!sync.initialized){
    let items=await client.instruments();
    if(generation!==this.generation||!this.state.enabled)return;
    if(job!.symbols.length)items=items.filter(i=>job!.symbols.includes(i.symbol));
    this.ctx.storage.transactionSync(()=>{this.ctx.storage.sql.exec('DELETE FROM app_queue');this.ctx.storage.sql.exec('DELETE FROM app_staging');items.forEach((item,i)=>this.ctx.storage.sql.exec('INSERT INTO app_queue VALUES(?,?)',i,JSON.stringify(item)));});
    sync.total=items.length;sync.initialized=true;await this.ctx.storage.put('sync',sync);
   }
   this.state.phase='connecting';this.state.message=`正在同步 App 合约 ${sync.completed} / ${sync.total}`;
   await this.job('/progress',{source:'lexapp',id:sync.id,lease:sync.lease,completed:sync.completed,total:sync.total});
   const queue=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM app_queue WHERE position>=? ORDER BY position LIMIT 8',sync.completed)].map(r=>JSON.parse(r.payload) as AppInstrument);
   const results=await Promise.allSettled(queue.map(async item=>appContract(item,await client.detail(item.instrumentId))));
   if(generation!==this.generation||!this.state.enabled)return;
   // A newer manual sync owns its own job; an old in-flight batch cannot publish it.
   const current=(await this.job('/jobs')).jobs.find((j:any)=>j.source==='lexapp');
   if(current?.id!==sync.id){await this.ctx.storage.delete('sync');return;}
   if(generation!==this.generation||!this.state.enabled)return;
   for(const result of results)if(result.status==='rejected')throw result.reason;
   for(const result of results){
    if(result.status==='rejected')throw result.reason;
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO app_staging VALUES(?,?)',result.value.symbol,JSON.stringify(result.value));sync.completed++;
   }
   await this.ctx.storage.put('sync',sync);
   await this.job('/progress',{source:'lexapp',id:sync.id,lease:sync.lease,completed:sync.completed,total:sync.total});
   if(sync.completed<sync.total){delay=1000;return;}
   const rows=validateContracts([...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM app_staging')].map(r=>JSON.parse(r.payload) as Contract),'lexapp');
   const staged=await this.contracts().fetch('https://contracts/stage',{method:'POST',body:JSON.stringify({source:'lexapp',id:sync.id,lease:sync.lease,contracts:rows})});
   if(!staged.ok||(await staged.json() as {accepted?:number}).accepted!==rows.length)throw Error('App catalog stage was not acknowledged');
   const committed=await this.contracts().fetch('https://contracts/commit-staged',{method:'POST',body:JSON.stringify({source:'lexapp',id:sync.id,lease:sync.lease,total:sync.total})});
   if(!committed.ok||(await committed.json() as {accepted?:number}).accepted!==sync.total)throw Error('App catalog commit was not acknowledged');
   const count=await this.contracts().fetch('https://contracts/?'+new URLSearchParams({source:'lexapp',allowed:'["lexapp"]',limit:'1'}));
   this.state.catalogCount=(await count.json() as {total:number}).total;this.state.lastContractAt=Date.now();this.state.phase='connected';this.state.message='App 合约目录已同步';this.state.failures=0;await this.ctx.storage.delete('sync');delay=30000;
  }catch(error){
   if(generation===this.generation){this.state.phase='error';this.state.message=error instanceof Error?error.message:'App catalog unavailable';this.state.failures++;delay=Math.min(60000,5000*2**Math.min(this.state.failures,4));}
  }finally{await this.store();if(generation===this.generation&&this.state.enabled)await this.ctx.storage.setAlarm(Date.now()+delay);}
 }
}
// Rename preserves the namespace while retiring old in-flight runtime code.
export class LexAppCatalogControlRoom extends LexAppCatalogRoom {}
