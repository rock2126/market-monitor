import assert from 'node:assert/strict';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

const directory=await mkdtemp(path.join(tmpdir(),'monitor-quote-transport-'));
const entry=`
import {QuoteRoom} from ${JSON.stringify(path.resolve('src/worker.ts'))};
import {QuotePublisher} from ${JSON.stringify(path.resolve('src/quote-publisher.ts'))};
import {DurableObject} from 'cloudflare:workers';
export class QuoteFixture extends QuoteRoom {
 loseAck=false;
 async fetch(request){
  const url=new URL(request.url);
  if(url.pathname==='/stats')return Response.json(this.ctx.storage.sql.exec('SELECT http,upgrades,messages FROM fixture_counts WHERE id=1').one());
  if(url.pathname==='/lose-ack'){this.loseAck=true;return Response.json({ok:true});}
  if(url.pathname==='/reject'){
   this.ctx.storage.sql.exec("CREATE TRIGGER reject_tick BEFORE UPDATE ON histories WHEN instr(NEW.payload,'reject-me')>0 BEGIN SELECT RAISE(ABORT,'fixture write failure'); END");
   return Response.json({ok:true});
  }
  if(url.pathname==='/allow'){this.ctx.storage.sql.exec('DROP TRIGGER reject_tick');return Response.json({ok:true});}
  if(url.pathname==='/disconnect'){for(const ws of this.ctx.getWebSockets('ingest'))ws.close(1000);return Response.json({ok:true});}
  if(url.pathname==='/reload')return new QuoteRoom(this.realCtx,this.env).fetch(new Request('https://fixture/'));
  if(url.pathname==='/ingest-stream')this.ctx.storage.sql.exec('UPDATE fixture_counts SET upgrades=upgrades+1 WHERE id=1');
  if(url.pathname==='/'&&request.method==='POST')this.ctx.storage.sql.exec('UPDATE fixture_counts SET http=http+1 WHERE id=1');
  return super.fetch(request);
 }
 constructor(ctx,env){super(ctx,env);this.realCtx=ctx;ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_counts(id INTEGER PRIMARY KEY,http INTEGER,upgrades INTEGER,messages INTEGER)');ctx.storage.sql.exec('INSERT OR IGNORE INTO fixture_counts VALUES(1,0,0,0)');}
 webSocketMessage(ws,message){
  if(ws.deserializeAttachment()?.role==='ingest')this.ctx.storage.sql.exec('UPDATE fixture_counts SET messages=messages+1 WHERE id=1');
  if(this.loseAck){this.loseAck=false;this.ingest(JSON.parse(message).ticks);ws.close(1000);return;}
  super.webSocketMessage(ws,message);
 }
}
export class LegacyFixture extends QuoteFixture {
 async fetch(request){
  if(new URL(request.url).pathname==='/ingest-stream')return super.fetch(new Request('https://fixture/stream',{headers:{Upgrade:'websocket'}}));
  return super.fetch(request);
 }
}
export class ClientFixture extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.publisher=new QuotePublisher(env.QUOTES);}
 async fetch(request){const {symbol,ticks,at,close}=await request.json();
  if(close){this.publisher.closeAll();return Response.json({ok:true});}
  try{if(ticks){await this.publisher.send(symbol,ticks);return Response.json({ok:true});}
   return Response.json({ticks:await this.publisher.latest(symbol,at)});
  }catch{return Response.json({error:'fixture request failed'},{status:502});}
 }
}
export default {fetch(){return new Response('fixture')}};
`;
let mf;
try{
 await writeFile(path.join(directory,'worker.ts'),entry);
 await writeFile(path.join(directory,'wrangler.json'),JSON.stringify({name:'quote-transport-fixture',main:'worker.ts',compatibility_date:'2026-10-01'}));
 execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--config',path.join(directory,'wrangler.json'),'--outdir',path.join(directory,'dist')],{stdio:'pipe'});
 mf=new Miniflare({workers:convertV4MiniflareOptions({name:'quote-transport-fixture',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'dist/worker.js'),compatibilityDate:'2026-10-01',
  durableObjects:{QUOTES:{className:'QuoteFixture',useSQLite:true},CLIENT:{className:'ClientFixture',useSQLite:true}},bindings:{SOURCES:JSON.stringify([{id:'lexapp'},{id:'honorpro'}]),SYMBOLS:'XAUUSD'},
  outboundService:()=>{throw Error('External calls forbidden');}
 }).workers});
 const quoteNs=await mf.getDurableObjectNamespace('QUOTES'),quotes=quoteNs.get(quoteNs.idFromName('XAUUSD'));
 const clientNs=await mf.getDurableObjectNamespace('CLIENT'),client=clientNs.get(clientNs.idFromName('sender'));
 const call=(body)=>client.fetch('https://client/',{method:'POST',body:JSON.stringify({symbol:'XAUUSD',...body})});
 const stats=async()=>await(await quotes.fetch('https://fixture/stats')).json();
 const snapshot=async()=>await(await quotes.fetch('https://fixture/reload')).json();
 const at=Date.now(),tick=(i)=>({source:'lexapp',symbol:'XAUUSD',time:at+i,received:at+i,bid:100+i,ask:101+i,point:1,eventId:'tick-'+i});
 for(let i=0;i<20;i++)assert.equal((await call({ticks:[tick(i)]})).status,200);
 let cost=await stats();assert.equal(cost.upgrades,1);assert.equal(cost.http,0);assert.equal(cost.messages,20);
 const all=(await snapshot()).ticks;assert.equal(all.length,20);assert.equal(all[19].received,at+19);
 for(let i=0;i<20;i++){
  const r=await call({at:at+10}),data=await r.json();assert.equal(data.ticks[0].eventId,'tick-10');assert.equal(data.ticks[0].recentTicks,11);
 }
 cost=await stats();assert.equal(cost.upgrades,1);assert.equal(cost.http,0);assert.equal(cost.messages,40);
 // Handshake deadlines must not terminate an already established channel.
 await new Promise(resolve=>setTimeout(resolve,11000));
 assert.equal((await call({at:at+10})).status,200);assert.equal((await stats()).upgrades,1);
 // Ordinary subscriber sockets can neither ingest nor receive producer ACKs.
 const view=(await quotes.fetch('https://fixture/stream',{headers:{Upgrade:'websocket'}})).webSocket;view.accept();
 const frames=[];view.addEventListener('message',e=>frames.push(JSON.parse(e.data)));
 view.send(JSON.stringify({id:'unauthorized',ticks:[tick(99)]}));
 assert.equal((await call({ticks:[tick(20)]})).status,200);
 assert.ok(!(await snapshot()).ticks.some(t=>t.eventId==='tick-99'));
 assert.ok(frames.every(p=>!p.id&&!p.ok));
 // Commit succeeded but acknowledgement was lost: HTTP retry must deduplicate.
 await quotes.fetch('https://fixture/lose-ack');assert.equal((await call({ticks:[tick(21)]})).status,200);
 assert.equal((await snapshot()).ticks.filter(t=>t.eventId==='tick-21').length,1);
 assert.equal((await stats()).http,1);
 await call({close:true});assert.equal((await call({ticks:[tick(22)]})).status,200);
 assert.equal((await stats()).upgrades,2);
 // A transaction failure must leave memory retryable, not appear as a duplicate.
 await quotes.fetch('https://fixture/reject');
 const rejected={...tick(23),eventId:'reject-me'};assert.equal((await call({ticks:[rejected]})).status,502);
 assert.ok(!(await snapshot()).ticks.some(t=>t.eventId==='reject-me'));
 await quotes.fetch('https://fixture/allow');assert.equal((await call({ticks:[rejected]})).status,200);
 assert.equal((await snapshot()).ticks.filter(t=>t.eventId==='reject-me').length,1);
 view.close();await call({close:true});
 // Same client against old receiver code during rolling deployment uses HTTP.
 await mf.dispose();mf=undefined;
 const legacy=new Miniflare(convertV4MiniflareOptions({name:'legacy-transport-fixture',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'dist/worker.js'),compatibilityDate:'2026-10-01',
  durableObjects:{QUOTES:{className:'LegacyFixture',useSQLite:true},CLIENT:{className:'ClientFixture',useSQLite:true}},bindings:{SOURCES:'[{"id":"lexapp"}]',SYMBOLS:'XAUUSD'}
 }));mf=legacy;
 const oldClients=await legacy.getDurableObjectNamespace('CLIENT'),oldClient=oldClients.get(oldClients.idFromName('sender'));
 const fallback=await oldClient.fetch('https://client/',{method:'POST',body:JSON.stringify({symbol:'XAUUSD',ticks:[tick(0)]})});assert.equal(fallback.status,200);
 const oldQuotes=await legacy.getDurableObjectNamespace('QUOTES'),oldQuote=oldQuotes.get(oldQuotes.idFromName('XAUUSD'));
 assert.equal((await(await oldQuote.fetch('https://fixture/stats')).json()).http,1);
 console.log('PASS: immediate ordered quote delivery and as-of reads reuse one WebSocket; durable ACK, lost-ACK deduplication, failed-write retry, producer isolation, close/reconnect and old-code HTTP fallback');
}finally{await mf?.dispose();await rm(directory,{recursive:true,force:true});}
