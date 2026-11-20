import assert from 'node:assert/strict';
import {Miniflare,Response,convertV4MiniflareOptions} from 'miniflare';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHmac} from 'node:crypto';

const directory=await mkdtemp(path.join(tmpdir(),'monitor-alert-test-'));
const entry=`export {LarkAlertRoom} from ${JSON.stringify(path.resolve('src/lark-alerts.ts'))};
import {DurableObject} from 'cloudflare:workers';
export class HealthFixture extends DurableObject{async fetch(request){const u=new URL(request.url);if(u.pathname==='/record'){await this.ctx.storage.put('capture',await request.json());return Response.json({recorded:true});}if(u.pathname==='/replay'){const c=await this.ctx.storage.get('capture');return c&&c.id===u.searchParams.get('id')?Response.json({at:c.at,rows:[{source:'fixture',bid:1,ask:2}]}):Response.json({},{status:404});}if(u.pathname==='/set'){await this.ctx.storage.put('health',await request.json());return Response.json({ok:true});}return Response.json(await this.ctx.storage.get('health')??{enabled:true,activeSymbols:1,connected:false,lastPacketAt:Date.now(),targets:[]});}}
export default {fetch(){return new Response('fixture')}};`;
await writeFile(path.join(directory,'worker.ts'),entry);
await writeFile(path.join(directory,'wrangler.json'),JSON.stringify({name:'alerts-fixture',main:'worker.ts',compatibility_date:'2026-10-01'}));
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--config',path.join(directory,'wrangler.json'),'--outdir',path.join(directory,'dist')],{stdio:'pipe'});
let fail=true;const sent=[];
const mf=new Miniflare({...convertV4MiniflareOptions({name:'alerts-fixture',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'dist/worker.js'),compatibilityDate:'2026-10-01',
 durableObjects:{ALERTS:{className:'LarkAlertRoom',useSQLite:true},METAAPI:{className:'HealthFixture',useSQLite:true},METAAPI_STREAM:{className:'HealthFixture',useSQLite:true},LEXAPP_STREAM:{className:'HealthFixture',useSQLite:true},LEXAPP_CATALOG:{className:'HealthFixture',useSQLite:true},QUOTES:{className:'HealthFixture',useSQLite:true}},
 bindings:{SOURCES:JSON.stringify([{id:'honorpro',name:'HonorPro'},{id:'vantage',name:'Vantage'},{id:'lexapp',name:'Lex App ws'}]),METAAPI_STREAMING:'true',LARK_WEBHOOK_URL:'https://open.larksuite.com/open-apis/bot/v2/hook/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',LARK_SIGNING_SECRET:'fixture-signing-secret',LARK_ALERTS_ENABLED:'true'},
 outboundService:async request=>{assert.equal(request.method,'POST');const u=new URL(request.url);assert.equal(u.hostname,'open.larksuite.com');const body=await request.json();assert.equal(body.sign,createHmac('sha256',body.timestamp+'\nfixture-signing-secret').update('').digest('base64'));assert.equal(body.msg_type,'text');sent.push(body);return Response.json(fail?{code:9499,msg:'private webhook failure'}:{code:0});}
}),unsafeInspectDurableObjects:true});
try{
 const ns=await mf.getDurableObjectNamespace('ALERTS'),room=ns.get(ns.idFromName('monitor'));
 const status=async()=>await(await room.fetch('https://alerts/status')).json();
 assert.equal((await status()).configured,true);
 const test=await room.fetch('https://alerts/test',{method:'POST'});assert.equal(test.status,200);assert.equal(sent.length,1);let state=await status();assert.equal(state.pending,1);assert.ok(!JSON.stringify(state).includes('private webhook'));assert.ok(!JSON.stringify(state).includes('fixture-signing-secret'));
 assert.equal((await room.fetch('https://alerts/test',{method:'POST'})).status,429);
 const storage=await mf.unsafeGetDurableObjectStorage('alerts-fixture','LarkAlertRoom',{name:'monitor'});
 let event=state.events[0];event.nextAt=Date.now()-1;await storage.exec('UPDATE alert_events SET payload=? WHERE id=?',JSON.stringify(event),event.id);fail=false;
 await room.fetch('https://alerts/check',{method:'POST'});state=await status();assert.equal(state.pending,0);assert.ok(state.events[0].deliveredAt);assert.equal(sent.length,2);
 // Legacy queued messages must never be replayed after rule changes.
 const old={...event,id:'legacy-old',key:'honorpro:connection',kind:'alert',deliveredAt:undefined,at:Date.now(),nextAt:0};
 await storage.exec('INSERT INTO alert_events VALUES(?,?,?)',old.id,old.at,JSON.stringify(old));
 await room.fetch('https://alerts/check',{method:'POST'});state=await status();
 assert.ok(!state.events.some(e=>e.id==='legacy-old'));assert.equal(sent.length,2);
 assert.equal(state.rules.deviationBps,10);assert.equal(state.rules.stagnationSeconds,10);assert.equal(state.rules.checkIntervalSeconds,5);
 const setFixture=async(binding,name,payload)=>{
  const ns=await mf.getDurableObjectNamespace(binding);
  await ns.get(ns.idFromName(name)).fetch('https://fixture/set',{method:'POST',body:JSON.stringify(payload)});
 };
 const symbol='compare:%5B%22energy%22%2C%22UKOIL%22%2C%22USD%22%2Cnull%2Cnull%5D';
 await setFixture('LEXAPP_STREAM','lexapp-instruments-v2',{connected:true,enabled:true,targets:[{symbol}]});
 const sample=async(price,skew,secondReference=false)=>{
  const now=Date.now();
  const peer={symbol,source:'honorpro',bid:60000,ask:60000,time:now,received:now};
  await setFixture('QUOTES',symbol,{ticks:[peer,...(secondReference?[{...peer,source:'vantage'}]:[]),{...peer,source:'lexapp',bid:price,ask:price,time:now-skew}]});
  await room.fetch('https://alerts/check',{method:'POST'});
  return status();
 };
 state=await sample(59940,0);assert.equal(state.incidents.length,0);
 state=await sample(59939,1001);assert.equal(state.incidents.length,0);
 state=await sample(59939,250);
 assert.equal(state.incidents.length,0);
 await storage.exec("UPDATE incidents SET payload=json_set(payload,'$.firstBadAt',?) WHERE key=?",Date.now()-30001,'lex-price-v2:deviation:honorpro:'+symbol);
 state=await sample(59939,250);
 assert.equal(state.incidents.length,1);
 const opened=state.events.find(e=>e.kind==='alert');
 assert.equal(opened.evidence.lex.bid,59939);assert.equal(opened.evidence.skewMs,250);
 assert.ok(opened.deliveredAt);
 const replay=await room.fetch('https://alerts/replay?id='+opened.episodeId);
 assert.equal(replay.status,200);assert.equal((await replay.json()).at,opened.at);
 assert.ok(opened.key.endsWith(symbol));
 assert.equal(opened.condition,'中间价偏离超过 10 BPS：UKOIL / honorpro');
 assert.equal(state.incidents[0].condition,opened.condition);
 assert.doesNotMatch(sent.at(-1).content.text,/compare:/);
 assert.match(sent.at(-1).content.text,/\n时间：.+（北京时间）/);
 assert.ok(opened.evidenceLines.every(line=>sent.at(-1).content.text.includes(line)));
 state=await sample(60000,1200);assert.equal(state.incidents.length,1);
 assert.equal(state.incidents[0].healthyAt,undefined);
 state=await sample(59940,0);assert.ok(state.incidents[0].healthyAt);
 const existing=state.incidents[0];existing.healthyAt-=120001;
 await storage.exec('UPDATE incidents SET payload=? WHERE key=?',JSON.stringify(existing),existing.key);
 state=await sample(59940,50);assert.equal(state.incidents.length,0);
 const recovered=state.events.find(e=>e.kind==='recovery');
 assert.equal(recovered.condition,opened.condition);
 assert.doesNotMatch(sent.at(-1).content.text,/compare:/);
 assert.equal(recovered.evidence.signedBps,-10);
 assert.equal(recovered.evidence.skewMs,50);
 assert.equal(recovered.detailOnly,true);
 const sentAtOpen=3;
 assert.equal(sent.length,sentAtOpen);
 // A relapse of the same symbol stays quiet, while a second symbol opens independently.
 const second='BTCUSD';
 await setFixture('LEXAPP_STREAM','lexapp-instruments-v2',{connected:true,enabled:true,targets:[{symbol},{symbol:second}]});
 const secondPeer={symbol:second,source:'honorpro',bid:100,ask:100,time:Date.now(),received:Date.now()};
 await setFixture('QUOTES',second,{ticks:[secondPeer,{...secondPeer,source:'lexapp',bid:102,ask:102}]});
 await sample(59939,0,true);
 await storage.exec("UPDATE incidents SET payload=json_set(payload,'$.firstBadAt',?) WHERE key LIKE 'lex-price-v2:deviation:%'",Date.now()-30001);
 state=await sample(59939,0,true);
 assert.ok(state.events.some(e=>e.detailOnly&&e.condition.endsWith('/ vantage')&&e.episodeId===opened.episodeId));
 assert.equal(sent.length,sentAtOpen+1);
 assert.match(sent.at(-1).content.text,/BTCUSD/);
 assert.ok(state.events.some(e=>e.kind==='alert'&&e.episodeId===opened.episodeId&&e.detailOnly));
 await sample(59940,0,true);
 await storage.exec("UPDATE incidents SET payload=json_set(payload,'$.healthyAt',?) WHERE key IN (?,?)",Date.now()-120001,opened.key,opened.key.replace('honorpro','vantage'));
 await sample(59940,0,true);
 await storage.exec("UPDATE symbol_episodes SET payload=json_set(payload,'$.quietSince',?) WHERE symbol=?",Date.now()-900001,symbol);
 await sample(59940,1200);assert.equal(sent.length,sentAtOpen+1);
 state=await sample(59940,0,true);
 assert.equal(sent.length,sentAtOpen+2);
 assert.match(sent.at(-1).content.text,/^✅ UKOIL 行情已恢复/);
 assert.match(sent.at(-1).content.text,/每项都要连续正常 2 分钟/);
 assert.match(sent.at(-1).content.text,/随后又观察了 15 分/);
 assert.ok(state.events.some(e=>e.quietSince&&e.episodeId===opened.episodeId&&e.deliveredAt));
 await sample(59940,0);assert.equal(sent.length,sentAtOpen+2);
 console.log('PASS: durable alert lifecycle, Lark signature, business-error retries, send confirmation, deduplication and recovery; fixtures only');
}finally{await mf.dispose();await rm(directory,{recursive:true,force:true});}
