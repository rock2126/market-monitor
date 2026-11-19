import {LEXAPP_OBJECT_NAME} from './providers/lexapp-settings';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from './env';
import {METAAPI_SOURCES} from './providers/metaapi-settings';
import {ALERT_RULE_VERSION,MAX_QUOTE_SKEW_MS,deviationLines,observations,transition,type Incident,type AlertEvent} from './alert-model';
export function webhookUrl(raw:string){const url=new URL(raw);if(url.protocol!=='https:'||!['open.larksuite.com','open.feishu.cn'].includes(url.hostname)||!/^\/open-apis\/bot\/v2\/hook\/[a-fA-F0-9-]{20,80}$/.test(url.pathname)||url.port||url.username||url.password||url.search||url.hash)throw Error('Invalid Lark webhook');return url;}
export async function larkMessage(event:AlertEvent,secret?:string){
 const time=(at:number)=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 const title=event.kind==='test'?'[测试] Market Monitor 报警通道验证':event.kind==='recovery'?(event.evidence?'[恢复] Market Monitor 中间价偏离回到阈值内':'[恢复] Market Monitor 行情恢复'):'[异常] Market Monitor 行情监控';
 const text=[title,'事件编号：'+event.id,'来源：'+event.name,'项目：'+event.condition,...(event.evidence?deviationLines(event.evidence):[]),'时间：'+time(event.at)+'（北京时间）',event.kind==='test'?'这是一条通道测试消息，不代表发生故障。':(event.kind==='recovery'?'从报警至确认恢复：':'持续时间：')+Math.max(0,Math.floor((event.at-event.since)/1000))+' 秒','查看：https://market-monitor.chenwei1996.com/portal.html#alerts'].join('\n');
 const body:Record<string,unknown>={msg_type:'text',content:{text}};
 if(secret){const timestamp=String(Math.floor(Date.now()/1000)),encoder=new TextEncoder();const key=await crypto.subtle.importKey('raw',encoder.encode(timestamp+'\n'+secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);body.timestamp=timestamp;body.sign=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',key,new Uint8Array()))));}
 return body;
}
export class LarkAlertRoom extends DurableObject<Env>{
 private running?:Promise<void>;
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS incidents (key TEXT PRIMARY KEY,payload TEXT NOT NULL)');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS alert_events (id TEXT PRIMARY KEY,at INTEGER NOT NULL,payload TEXT NOT NULL)');}
 private configured(){try{return Boolean(this.env.LARK_WEBHOOK_URL&&webhookUrl(this.env.LARK_WEBHOOK_URL));}catch{return false;}}
 async fetch(request:Request){const url=new URL(request.url);
  if(url.pathname==='/status'){const incidents=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM incidents')].map(r=>JSON.parse(r.payload) as Incident),events=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events ORDER BY at DESC LIMIT 100')].map(r=>JSON.parse(r.payload) as AlertEvent).map(e=>({...e,evidenceLines:e.evidence?deviationLines(e.evidence):undefined}));return Response.json({configured:this.configured(),enabled:this.env.LARK_ALERTS_ENABLED==='true',channel:'Lark 群机器人',lastCheckAt:await this.ctx.storage.get('lastCheckAt'),lastCheckError:await this.ctx.storage.get('lastCheckError'),incidents:incidents.filter(i=>i.active),pending:events.filter(e=>!e.deliveredAt).length,events,rules:{checkIntervalSeconds:5,deviationBps:10,maxQuoteSkewMs:MAX_QUOTE_SKEW_MS,stagnationSeconds:10,recoveryPersistenceSeconds:5,scope:'仅 Lex App ws 活跃品种的跨源中间价偏离与停价；需有新鲜同品种参考报价'}});}
  if(url.pathname==='/test'&&request.method==='POST'){
   if(!this.configured())return Response.json({error:'Lark 机器人尚未配置'},{status:503});
   const recent=await this.ctx.storage.get<number>('lastTestAt');if(recent&&Date.now()-recent<60000)return Response.json({error:'测试消息每分钟最多一次'},{status:429});await this.ctx.storage.put('lastTestAt',Date.now());
   const now=Date.now(),event:AlertEvent={id:crypto.randomUUID(),key:'test',source:'monitor',name:'Market Monitor',condition:'Lark 通道联通',kind:'test',at:now,since:now,attempts:0,nextAt:now};this.saveEvent(event);await this.deliver();return Response.json({queued:true,id:event.id});
  }
  if(url.pathname==='/check'&&request.method==='POST'){if(!this.running)this.running=this.check().catch(async()=>{await this.ctx.storage.put('lastCheckError','本轮检测失败，下一轮重试');throw Error('Alert check failed');}).finally(()=>{this.running=undefined;});await this.running;return Response.json({checked:true});}
  return new Response('Not found',{status:404});
 }
 private saveEvent(event:AlertEvent){this.ctx.storage.sql.exec('INSERT OR REPLACE INTO alert_events VALUES(?,?,?)',event.id,event.at,JSON.stringify(event));}
 private async check(){
  const sources=(JSON.parse(this.env.SOURCES) as {id:string;name:string}[]).filter(s=>METAAPI_SOURCES.includes(s.id as any)||s.id==='lexapp');
  const enabled=new Set(sources.map(s=>s.id));
  this.ctx.storage.sql.exec("DELETE FROM alert_events WHERE json_extract(payload,'$.deliveredAt') IS NULL AND json_extract(payload,'$.source') NOT IN (SELECT value FROM json_each(?))",JSON.stringify([...enabled,'monitor']));
  const lex=sources.find(s=>s.id==='lexapp');
  const timeout=()=>({signal:AbortSignal.timeout(8000)});
  let incomplete=false;
  const health=lex?await Promise.all([
   this.env.LEXAPP_STREAM.get(this.env.LEXAPP_STREAM.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://app/health',timeout()).then(r=>{if(!r.ok)throw Error('Health read failed');return r.json<any>();}),
   this.env.LEXAPP_CATALOG.get(this.env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/status',timeout()).then(r=>{if(!r.ok)throw Error('Catalog read failed');return r.json<any>();})
  ]).then(([stream,catalog])=>{
   if(!Array.isArray(stream.targets))throw Error('Invalid Lex health response');
   return [{source:lex.id,name:lex.name,enabled:catalog.enabled,targets:stream.targets}];
  }).catch(()=>{incomplete=true;return [{source:lex.id,name:lex.name,enabled:true,targets:undefined}];}):[];
  const app=health[0];
  const quoteRows=await Promise.all((app?.targets??[]).map(async (t:{symbol:string})=>{
   const r=await this.env.QUOTES.get(this.env.QUOTES.idFromName(t.symbol)).fetch('https://room/latest',timeout());if(!r.ok)throw Error('Quote read failed');
   return (await r.json() as {ticks:any[]}).ticks.filter(q=>enabled.has(q.source));
  }).map((read:Promise<any[]>)=>read.catch(()=>{incomplete=true;return [];})));
  const now=Date.now();
  const watched=new Set<string>((app?.targets??[]).map((t:{symbol:string})=>t.symbol));
  const observationsNow=observations(health,now,quoteRows.flat()),seen=new Set(observationsNow.map(o=>o.key));
  this.ctx.storage.transactionSync(()=>{
   for(const observation of observationsNow){const stored=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM incidents WHERE key=?',observation.key)][0];const {incident,event}=transition(stored?JSON.parse(stored.payload):undefined,observation,now,5000);this.ctx.storage.sql.exec('INSERT OR REPLACE INTO incidents VALUES(?,?)',incident.key,JSON.stringify(incident));if(event)this.saveEvent(event);}
   // An expired watch lease is no longer monitored. Do not send a false
   // recovery notice or retain candidate anomalies for an inactive instrument.
   for(const stored of this.ctx.storage.sql.exec<{key:string,payload:string}>('SELECT key,payload FROM incidents')){
    if(seen.has(stored.key))continue;
    const symbol=stored.key.slice(ALERT_RULE_VERSION.length).replace(/^(?:deviation:[^:]+:|stagnation:)/,'');
    if(stored.key.startsWith(ALERT_RULE_VERSION)&&app?.enabled!==false&&(watched.has(symbol)||(incomplete&&!app?.targets))){
     // A missing quote or failed health read interrupts recovery confirmation.
     const incident=JSON.parse(stored.payload) as Incident;
     delete incident.firstBadAt;
     delete incident.healthyAt;
     this.ctx.storage.sql.exec('UPDATE incidents SET payload=? WHERE key=?',JSON.stringify(incident),stored.key);
    }else{
     this.ctx.storage.sql.exec('DELETE FROM incidents WHERE key=?',stored.key);
    }
   }
  });
  await this.ctx.storage.put({lastCheckAt:now,lastCheckError:incomplete?'部分行情读取失败，对应偏离判断暂停':null});await this.deliver();
 }
 private async deliver(){
  this.ctx.storage.sql.exec("DELETE FROM alert_events WHERE json_extract(payload,'$.deliveredAt') IS NULL AND (json_extract(payload,'$.at') < ? OR (json_extract(payload,'$.key') NOT LIKE ? AND json_extract(payload,'$.key') != 'test'))",Date.now()-60000,ALERT_RULE_VERSION+'%');
  if(this.env.LARK_ALERTS_ENABLED!=='true'||!this.configured())return;
  const enabled=new Set((JSON.parse(this.env.SOURCES) as {id:string}[]).map(s=>s.id));
  const pending=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events ORDER BY at')].map(r=>JSON.parse(r.payload) as AlertEvent).filter(e=>!e.deliveredAt&&(e.source==='monitor'||enabled.has(e.source)));
  for(const event of pending.slice(0,10)){
   if(event.nextAt>Date.now())continue;
   try{const body=await larkMessage(event,this.env.LARK_SIGNING_SECRET);const r=await fetch(webhookUrl(this.env.LARK_WEBHOOK_URL!),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'manual'});if(!r.ok){await r.body?.cancel();throw Error('Lark HTTP '+r.status);}const response=await r.json() as {code?:number;StatusCode?:number};if((response.code??response.StatusCode)!==0)throw Error('Lark rejected message');event.deliveredAt=Date.now();event.error=undefined;}
   catch{event.attempts++;event.error='Lark 消息未确认送达，等待重试';event.nextAt=Date.now()+Math.min(900000,10000*2**Math.min(event.attempts,7));}
   this.saveEvent(event);
  }
  const remaining=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events')].map(r=>JSON.parse(r.payload) as AlertEvent).filter(e=>!e.deliveredAt&&(e.source==='monitor'||enabled.has(e.source)));
  if(remaining.length)await this.ctx.storage.setAlarm(Math.max(Date.now()+1000,Math.min(Date.now()+5000,...remaining.map(e=>e.nextAt))));else if(this.env.LARK_ALERTS_ENABLED==='true')await this.ctx.storage.setAlarm(Date.now()+5000);else await this.ctx.storage.deleteAlarm();
  this.ctx.storage.sql.exec("DELETE FROM alert_events WHERE id IN (SELECT id FROM alert_events WHERE json_extract(payload,'$.deliveredAt') IS NOT NULL ORDER BY at DESC LIMIT -1 OFFSET 200)");
 }
 async alarm(){if(!this.running)this.running=this.check().finally(()=>{this.running=undefined;});try{await this.running;}finally{if(this.env.LARK_ALERTS_ENABLED==='true')await this.ctx.storage.setAlarm(Date.now()+5000);}}
}
