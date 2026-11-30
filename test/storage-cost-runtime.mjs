// Exercise production persistence paths in workerd, including its billed row
// counters. Fixtures never connect to external services or send notifications.
import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const directory=await mkdtemp(path.join(tmpdir(),'monitor-storage-cost-'));
const entry=`
import {QuoteRoom} from ${JSON.stringify(path.resolve('src/worker.ts'))};
import {LexAppStreamRoom} from ${JSON.stringify(path.resolve('src/providers/lexapp-stream-room.ts'))};
import {LarkAlertRoom} from ${JSON.stringify(path.resolve('src/lark-alerts.ts'))};
import {DurableObject} from 'cloudflare:workers';
function metered(room){
 const ctx=room.ctx,storage=ctx.storage,sql=storage.sql,meter={written:0};
 const wrappedSql=new Proxy(sql,{get(target,key){
  if(key==='exec')return (...args)=>{const cursor=target.exec(...args);meter.written+=cursor.rowsWritten;return cursor;};
  const value=target[key];return typeof value==='function'?value.bind(target):value;
 }});
 const wrappedStorage=new Proxy(storage,{get(target,key){if(key==='sql')return wrappedSql;const value=target[key];return typeof value==='function'?value.bind(target):value;}});
 room.ctx=new Proxy(ctx,{get(target,key){if(key==='storage')return wrappedStorage;const value=target[key];return typeof value==='function'?value.bind(target):value;}});
 return meter;
}
export class TargetFixture extends LexAppStreamRoom {
 constructor(ctx,env){super(ctx,env);this.realCtx=ctx;this.meter=metered(this);}
 async fetch(request){
  const action=new URL(request.url).pathname;this.meter.written=0;
  if(action==='/persist'||action==='/baseline'){
   this.targets=new Map((await request.json()).map(t=>[t.symbol,t]));
   if(action==='/persist')await this.store();
   else this.ctx.storage.transactionSync(()=>{const sql=this.ctx.storage.sql;sql.exec('DELETE FROM app_targets');for(const t of this.targets.values())sql.exec('INSERT INTO app_targets VALUES(?,?)',t.symbol,JSON.stringify(t));});
  }else if(action==='/reset')await super.fetch(request);
  else if(action==='/idle'){
   this.targets.clear();this.state.enabled=true;await this.alarm();
   return Response.json({alarm:await this.ctx.storage.getAlarm(),phase:this.state.phase});
  }else if(action==='/legacy'){
   const rows=await request.json();
   this.ctx.storage.sql.exec('DELETE FROM app_stream_snapshot');
   this.ctx.storage.sql.exec('DELETE FROM app_targets');
   for(const t of rows)this.ctx.storage.sql.exec('INSERT INTO app_targets VALUES(?,?)',t.symbol,JSON.stringify(t));
   await this.ctx.storage.put('state',{...this.state,enabled:false,phase:'legacy-fixture'});
   const fresh=new LexAppStreamRoom(this.realCtx,this.env);
   await this.ctx.blockConcurrencyWhile(async()=>{});await fresh.store();
   return fresh.fetch(new Request('https://fixture/health'));
  }
  else if(action==='/reload'){
   // Reconstruct the real class against the same storage, as after eviction.
   const fresh=new LexAppStreamRoom(this.realCtx,this.env);
   await this.ctx.blockConcurrencyWhile(async()=>{});
   return fresh.fetch(new Request('https://fixture/health'));
  }
  const saved=this.ctx.storage.sql.exec('SELECT payload FROM app_stream_snapshot WHERE id=1').toArray()[0];
  const progress=new Map(saved?JSON.parse(saved.payload).progress:[]);
  const rows=this.ctx.storage.sql.exec('SELECT payload FROM app_targets ORDER BY symbol').toArray().map(r=>{const t=JSON.parse(r.payload),p=progress.get(t.symbol);return p?.instrumentId===t.instrumentId?{...t,...p}:t;});
  return Response.json({written:this.meter.written,rows});
 }
}
export class QuoteFixture extends QuoteRoom {
 constructor(ctx,env){super(ctx,env);this.realCtx=ctx;this.meter=metered(this);}
 async fetch(request){
  if(new URL(request.url).pathname==='/reload')return new QuoteRoom(this.realCtx,this.env).fetch(new Request('https://fixture/'));
  this.meter.written=0;const response=await super.fetch(request);
  response.headers.set('X-Sql-Rows-Written',String(this.meter.written));return response;
 }
}
export class AlertFixture extends LarkAlertRoom {
 constructor(ctx,env){super(ctx,env);this.meter=metered(this);}
 async fetch(request){this.meter.written=0;const response=await super.fetch(request);response.headers.set('X-Sql-Rows-Written',String(this.meter.written));return response;}
}
export class HealthFixture extends DurableObject {
 async fetch(request){if(request.method==='POST')await this.ctx.storage.put('health',await request.json());return Response.json(await this.ctx.storage.get('health')??{enabled:true,targets:[]});}
}
export default {fetch(){return new Response('fixture')}};
`;
let mf;
try{
 await writeFile(path.join(directory,'worker.ts'),entry);
 await writeFile(path.join(directory,'wrangler.json'),JSON.stringify({name:'storage-cost-fixture',main:'worker.ts',compatibility_date:'2026-10-01'}));
 execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--config',path.join(directory,'wrangler.json'),'--outdir',path.join(directory,'dist')],{stdio:'pipe'});
 mf=new Miniflare(convertV4MiniflareOptions({name:'storage-cost-fixture',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'dist/worker.js'),compatibilityDate:'2026-10-01',
  durableObjects:{TARGETS:{className:'TargetFixture',useSQLite:true},QUOTES:{className:'QuoteFixture',useSQLite:true},ALERTS:{className:'AlertFixture',useSQLite:true},LEXAPP_STREAM:{className:'HealthFixture',useSQLite:true},LEXAPP_CATALOG:{className:'HealthFixture',useSQLite:true}},
  bindings:{SOURCES:JSON.stringify([{id:'lexapp',name:'Lex App ws'},{id:'honorpro',name:'HonorPro'}]),SYMBOLS:'XAUUSD'},
  outboundService:()=>{throw Error('No external calls allowed');}
 }));
 const targetNs=await mf.getDurableObjectNamespace('TARGETS'),targets=targetNs.get(targetNs.idFromName('targets'));
 const call=async(room,route,body)=>{
  const response=await room.fetch('https://fixture'+route,body===undefined?undefined:{method:'POST',body:JSON.stringify(body)});
  assert.equal(response.status,200);return {data:await response.json(),written:Number(response.headers.get('X-Sql-Rows-Written'))};
 };
 const rows=Array.from({length:158},(_,i)=>({symbol:'symbol-'+String(i).padStart(3,'0'),nativeSymbol:'native-'+i,instrumentId:'id-'+i,until:Date.now()+300000}));
 await call(targets,'/baseline',rows);
 const baseline=(await call(targets,'/baseline',rows)).data.written;
 await call(targets,'/persist',rows); // Bootstrap the single progress snapshot.
 const unchanged=(await call(targets,'/persist',rows)).data;
 assert.equal(unchanged.written,0);assert.deepEqual(unchanged.rows,rows);
 const changed=rows.map(t=>({...t,lastTime:123,lastEventId:'tick-'+t.symbol}));
 const updated=(await call(targets,'/persist',changed)).data;
 assert.equal(updated.written,1);assert.deepEqual(updated.rows,changed);
 assert.ok(updated.written<=baseline/2);
 const sparse=structuredClone(changed);sparse[0].lastTime++;
 assert.equal((await call(targets,'/persist',sparse)).data.written,1);
 const renewed=sparse.map(t=>({...t,until:t.until+60000}));
 const renewal=(await call(targets,'/persist',renewed)).data;
 assert.equal(renewal.written,158);assert.deepEqual(renewal.rows,renewed);
 const replaced=[...sparse.slice(1),{...sparse[0],symbol:'symbol-new',instrumentId:'new-id'}];
 const replacement=(await call(targets,'/persist',replaced)).data;
 assert.equal(replacement.rows.length,158);assert.ok(!replacement.rows.some(t=>t.symbol===sparse[0].symbol));
 assert.equal(replacement.rows.find(t=>t.symbol==='symbol-new').instrumentId,'new-id');
 // Reload reads durable targets; a reset must still remove every persisted row.
 const reloaded=(await call(targets,'/reload')).data;
 assert.deepEqual(reloaded.targets.map(t=>t.symbol).sort(),replaced.map(t=>t.symbol).sort());
 assert.equal((await call(targets,'/reset',{})).data.rows.length,0);
 const idle=(await call(targets,'/idle',{})).data;assert.equal(idle.alarm,null);assert.equal(idle.phase,'idle');
 const legacyRows=changed.slice(0,2);
 const migrated=(await call(targets,'/legacy',legacyRows)).data;
 assert.equal(migrated.phase,'legacy-fixture');assert.equal(migrated.targets[0].lastQuoteAt,123);
 const migratedReload=(await call(targets,'/reload')).data;
 assert.equal(migratedReload.phase,'legacy-fixture');assert.deepEqual(migratedReload.targets,migrated.targets);
 const quoteNs=await mf.getDurableObjectNamespace('QUOTES'),quotes=quoteNs.get(quoteNs.idFromName('XAUUSD'));
 const at=Date.now(),tick=(i,source='lexapp')=>({symbol:'XAUUSD',source,time:at+i,received:at+i,bid:100+i,ask:101+i,eventId:source+'-'+i});
 assert.equal((await call(quotes,'/',[tick(0)])).written,2);
 const second=await call(quotes,'/',[tick(1)]);assert.equal(second.written,1);
 assert.equal((await call(quotes,'/',[tick(1)])).written,0);
 await call(quotes,'/',Array.from({length:600},(_,i)=>tick(i+2)).concat(tick(0,'honorpro')));
 const snapshot=(await call(quotes,'/reload')).data.ticks;
 assert.equal(snapshot.filter(t=>t.source==='lexapp').length,500);
 assert.equal(snapshot.filter(t=>t.source==='honorpro').length,1);
 assert.equal(snapshot.filter(t=>t.source==='lexapp').at(-1).eventId,'lexapp-601');
 await call(quotes,'/record',{id:'capture',at:at+601});
 await call(quotes,'/',[tick(602)]);
 const replay=(await call(quotes,'/replay?id=capture')).data;
 assert.ok(replay.rows.length>0);assert.equal(replay.next!==null,true);
 // Replay pagination must retain the new post-event tick, not just its snapshot.
 let page=replay;while(page.next!==null)page=(await call(quotes,'/replay?id=capture&cursor='+page.next)).data;
 assert.equal(page.rows.at(-1).received,at+602);
 const alertsNs=await mf.getDurableObjectNamespace('ALERTS'),alerts=alertsNs.get(alertsNs.idFromName('monitor'));
 for(const binding of ['LEXAPP_STREAM','LEXAPP_CATALOG']){
  const ns=await mf.getDurableObjectNamespace(binding);
  await call(ns.get(ns.idFromName('lexapp-instruments-v2')),'/',{enabled:true,targets:[{symbol:'XAUUSD'}]});
 }
 // Equal fresh prices and unknown stagnation never create durable incidents.
 await call(quotes,'/',[tick(603,'lexapp'),tick(603,'honorpro')]);
 const healthy=await call(alerts,'/check',{});assert.equal(healthy.written,0);
 assert.equal((await call(alerts,'/check',{})).written,0);
 console.log(JSON.stringify({targetSqlRows:{legacyRewrite:baseline,allCursorsChanged:updated.written,unchanged:unchanged.written,allLeasesRenewed:renewal.written},historySqlRows:{firstInsert:2,update:second.written,duplicate:0},healthyAlertSqlRows:healthy.written}));
 console.log('PASS: production persistence row costs, incremental target updates/removal/reset/reload, durable bounded history, duplicate rejection and event replay');
}finally{await mf?.dispose();await rm(directory,{recursive:true,force:true});}
