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
export class HealthFixture extends DurableObject{async fetch(request){const u=new URL(request.url);if(u.pathname==='/set'){await this.ctx.storage.put('health',await request.json());return Response.json({ok:true});}return Response.json(await this.ctx.storage.get('health')??{enabled:true,activeSymbols:1,connected:false,lastPacketAt:Date.now(),targets:[]});}}
export default {fetch(){return new Response('fixture')}};`;
await writeFile(path.join(directory,'worker.ts'),entry);
await writeFile(path.join(directory,'wrangler.json'),JSON.stringify({name:'alerts-fixture',main:'worker.ts',compatibility_date:'2026-10-01'}));
execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--config',path.join(directory,'wrangler.json'),'--outdir',path.join(directory,'dist')],{stdio:'pipe'});
let fail=true;const sent=[];
const mf=new Miniflare({...convertV4MiniflareOptions({name:'alerts-fixture',modules:true,modulesRoot:directory,scriptPath:path.join(directory,'dist/worker.js'),compatibilityDate:'2026-10-01',
 durableObjects:{ALERTS:{className:'LarkAlertRoom',useSQLite:true},METAAPI:{className:'HealthFixture',useSQLite:true},METAAPI_STREAM:{className:'HealthFixture',useSQLite:true},LEXAPP_STREAM:{className:'HealthFixture',useSQLite:true},LEXAPP_CATALOG:{className:'HealthFixture',useSQLite:true},QUOTES:{className:'HealthFixture',useSQLite:true}},
 bindings:{SOURCES:JSON.stringify([{id:'honorpro',name:'HonorPro'},{id:'lexapp',name:'Lex App ws'}]),METAAPI_STREAMING:'true',LARK_WEBHOOK_URL:'https://open.larksuite.com/open-apis/bot/v2/hook/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',LARK_SIGNING_SECRET:'fixture-signing-secret',LARK_ALERTS_ENABLED:'true'},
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
 await setFixture('LEXAPP_STREAM','lexapp-instruments-v2',{connected:true,enabled:true,targets:[{symbol:'BTCUSD'}]});
 const sample=async(price,skew)=>{
  const now=Date.now();
  const peer={symbol:'BTCUSD',source:'honorpro',bid:60000,ask:60000,time:now,received:now};
  await setFixture('QUOTES','BTCUSD',{ticks:[peer,{...peer,source:'lexapp',bid:price,ask:price,time:now-skew}]});
  await room.fetch('https://alerts/check',{method:'POST'});
  return status();
 };
 state=await sample(59940,0);assert.equal(state.incidents.length,0);
 state=await sample(59939,1001);assert.equal(state.incidents.length,0);
 state=await sample(59939,250);
 assert.equal(state.incidents.length,1);
 const opened=state.events.find(e=>e.kind==='alert');
 assert.equal(opened.evidence.lex.bid,59939);assert.equal(opened.evidence.skewMs,250);
 assert.ok(opened.deliveredAt);
 assert.ok(opened.evidenceLines.every(line=>sent.at(-1).content.text.includes(line)));
 state=await sample(60000,1200);assert.equal(state.incidents.length,1);
 assert.equal(state.incidents[0].healthyAt,undefined);
 state=await sample(59940,0);assert.ok(state.incidents[0].healthyAt);
 const existing=state.incidents[0];existing.healthyAt-=5001;
 await storage.exec('UPDATE incidents SET payload=? WHERE key=?',JSON.stringify(existing),existing.key);
 state=await sample(59940,50);assert.equal(state.incidents.length,0);
 const recovered=state.events.find(e=>e.kind==='recovery');
 assert.equal(recovered.evidence.signedBps,-10);
 assert.equal(recovered.evidence.skewMs,50);
 assert.ok(recovered.evidenceLines.every(line=>sent.at(-1).content.text.includes(line)));
 console.log('PASS: durable alert lifecycle, Lark signature, business-error retries, send confirmation, deduplication and recovery; fixtures only');
}finally{await mf.dispose();await rm(directory,{recursive:true,force:true});}
