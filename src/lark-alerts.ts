import {usesMetaRpc} from './providers/metarpc';
import {QuotePublisher} from './quote-publisher';
import type {Contract} from './contracts';
import {instrumentUniverse} from './instruments';
import {LEXAPP_OBJECT_NAME} from './providers/lexapp-settings';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from './env';
import {METAAPI_SOURCES,providerObjectName,providerUrl} from './providers/metaapi-settings';
import {SYMBOL_QUIET_MS,ALERT_CONFIRM_MS,RECOVERY_CONFIRM_MS,ALERT_RULE_VERSION,MAX_QUOTE_SKEW_MS,alertDisplayText,alertEvidenceLines,observations,transition,type Incident,type AlertEvent} from './alert-model';
interface SymbolEpisode {id:string;since:number;conditions:string[];quietSince?:number}
function alertSymbol(key:string){
 return key.slice(ALERT_RULE_VERSION.length).replace(/^(?:deviation:[^:]+:|stagnation:)/,'');
}
export function webhookUrl(raw:string){const url=new URL(raw);if(url.protocol!=='https:'||!['open.larksuite.com','open.feishu.cn'].includes(url.hostname)||!/^\/open-apis\/bot\/v2\/hook\/[a-fA-F0-9-]{20,80}$/.test(url.pathname)||url.port||url.username||url.password||url.search||url.hash)throw Error('Invalid Lark webhook');return url;}
function durationText(ms:number){
 const total=Math.max(0,Math.floor(ms/1000));
 const hours=Math.floor(total/3600),minutes=Math.floor(total%3600/60),seconds=total%60;
 return [hours&&hours+' 小时',minutes&&minutes+' 分',seconds&&seconds+' 秒'].filter(Boolean).join(' ')||'0 秒';
}
export async function larkMessage(event:AlertEvent,secret?:string){
 const time=new Date(event.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 const symbol=alertDisplayText(event.key.startsWith(ALERT_RULE_VERSION+'symbol:')
  ?event.key.slice((ALERT_RULE_VERSION+'symbol:').length):alertSymbol(event.key));
 const lines:string[]=[];
 if(event.kind==='test'){
  lines.push('[测试] Market Monitor 报警通道验证','这是一条通道测试消息。');
 }else if(event.kind==='recovery'){
  lines.push('✅ '+symbol+' 行情已恢复');
  if(event.quietSince!==undefined){
   lines.push('首次发现异常后，过了 '+durationText(event.quietSince-event.since)+'，所有报警项都已恢复。',
    '这段时间已包含恢复确认：每项都要连续正常 '+RECOVERY_CONFIRM_MS/60000+' 分钟。',
    '随后又观察了 '+durationText(event.at-event.quietSince)+'，期间没有新的已确认异常。本轮报警结束。');
  }else{
   lines.push('本轮报警已结束。');
   if(event.healthySince!==undefined)lines.push('已连续正常 '+durationText(event.at-event.healthySince)+'。');
  }
  lines.push(...(event.items??[event.condition]).map(c=>'此前触发 · '+alertDisplayText(c)));
 }else{
  lines.push('⚠️ '+symbol+' 行情异常',alertDisplayText(event.condition),
   '已持续 '+durationText(event.at-event.since)+'。',...(event.items??[]).map(alertDisplayText));
 }
 const text=[...lines,'来源：'+event.name,'时间：'+time+'（北京时间）',...(alertEvidenceLines(event)??[]),
  '事件编号：'+(event.episodeId??event.id),'查看：https://market-monitor.chenwei1996.com/portal.html#alerts'].join('\n');
 const body:Record<string,unknown>={msg_type:'text',content:{text}};
 if(secret){const timestamp=String(Math.floor(Date.now()/1000)),encoder=new TextEncoder();const key=await crypto.subtle.importKey('raw',encoder.encode(timestamp+'\n'+secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);body.timestamp=timestamp;body.sign=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',key,new Uint8Array()))));}
 return body;
}
export class LarkAlertRoom extends DurableObject<Env>{
 private quotes=new QuotePublisher(this.env.QUOTES);
 private capturing?:Promise<void>;
 private running?:Promise<void>;
 private delivering?:Promise<void>;
 private renewing?:Promise<void>;
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS alert_recordings(id TEXT PRIMARY KEY,symbol TEXT,at INTEGER,ready INTEGER DEFAULT 0,diagnostics TEXT)');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS symbol_episodes (symbol TEXT PRIMARY KEY,payload TEXT NOT NULL)');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS incidents (key TEXT PRIMARY KEY,payload TEXT NOT NULL)');ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS alert_events (id TEXT PRIMARY KEY,at INTEGER NOT NULL,payload TEXT NOT NULL)');}
 private configured(){try{return Boolean(this.env.LARK_WEBHOOK_URL&&webhookUrl(this.env.LARK_WEBHOOK_URL));}catch{return false;}}
 async fetch(request:Request){const url=new URL(request.url);
  if(url.pathname==='/replay'){
   const id=url.searchParams.get('id')??'',cursor=Number(url.searchParams.get('cursor')??0);
   if(!Number.isSafeInteger(cursor)||cursor<0)return Response.json({error:'游标无效'},{status:400});
   const w=this.ctx.storage.sql.exec<{symbol:string;diagnostics:string|null}>('SELECT symbol,diagnostics FROM alert_recordings WHERE id=? AND at>=?',id,Date.now()-7*86400000).toArray()[0];
   if(!w)return Response.json({error:'该事件没有已保存的回放'},{status:404});
   const quotes=this.env.QUOTES.get(this.env.QUOTES.idFromName(w.symbol));
   const response=await quotes.fetch('https://quotes/replay?'+new URLSearchParams({id,cursor:String(cursor)}));
   if(!response.ok)return response;
   return Response.json({...await response.json<object>(),diagnostics:JSON.parse(w.diagnostics??'[]')});
  }
  if(url.pathname==='/status'){const incidents=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM incidents')].map(r=>JSON.parse(r.payload) as Incident),events=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events ORDER BY at DESC LIMIT 100')].map(r=>JSON.parse(r.payload) as AlertEvent).map(e=>({...e,condition:alertDisplayText(e.condition),items:e.items?.map(alertDisplayText),evidenceLines:alertEvidenceLines(e)}));return Response.json({configured:this.configured(),enabled:this.env.LARK_ALERTS_ENABLED==='true',channel:'Lark 群机器人',symbolEpisodes:[...this.ctx.storage.sql.exec<{symbol:string;payload:string}>('SELECT symbol,payload FROM symbol_episodes ORDER BY symbol')].map(row=>{
   const e=JSON.parse(row.payload) as SymbolEpisode;
   return {symbol:alertDisplayText(row.symbol),since:e.since,quietSince:e.quietSince,conditions:e.conditions.map(alertDisplayText)};
  }),backgroundWatch:await this.ctx.storage.get('backgroundWatch'),lastCheckAt:await this.ctx.storage.get('lastCheckAt'),lastCheckError:await this.ctx.storage.get('lastCheckError'),incidents:incidents.filter(i=>i.active).map(i=>({...i,condition:alertDisplayText(i.condition)})),pending:events.filter(e=>!e.deliveredAt&&!e.detailOnly).length,events,rules:{notificationGrouping:'symbol',symbolQuietSeconds:SYMBOL_QUIET_MS/1000,checkIntervalSeconds:5,deviationBps:10,maxQuoteSkewMs:MAX_QUOTE_SKEW_MS,stagnationSeconds:10,stagnationRequiresReferenceMove:true,alertPersistenceSeconds:ALERT_CONFIRM_MS/1000,recoveryPersistenceSeconds:RECOVERY_CONFIRM_MS/1000,scope:'仅 Lex App ws 活跃品种的跨源中间价偏离与停价；需有新鲜同品种参考报价'}});}
  if(url.pathname==='/renew-watch'&&request.method==='POST'){
   this.renewing??=this.renewWatch().finally(()=>{this.renewing=undefined;});
   await this.renewing;return Response.json({ok:true});
  }
  if(url.pathname==='/test'&&request.method==='POST'){
   if(!this.configured())return Response.json({error:'Lark 机器人尚未配置'},{status:503});
   const recent=await this.ctx.storage.get<number>('lastTestAt');if(recent&&Date.now()-recent<60000)return Response.json({error:'测试消息每分钟最多一次'},{status:429});await this.ctx.storage.put('lastTestAt',Date.now());
   const now=Date.now(),event:AlertEvent={id:crypto.randomUUID(),key:'test',source:'monitor',name:'Market Monitor',condition:'Lark 通道联通',kind:'test',at:now,since:now,attempts:0,nextAt:now};this.saveEvent(event);await this.deliver();return Response.json({queued:true,id:event.id});
  }
  if(url.pathname==='/check'&&request.method==='POST'){if(!this.running)this.running=this.check().catch(async()=>{await this.ctx.storage.put('lastCheckError','本轮检测失败，下一轮重试');throw Error('Alert check failed');}).finally(()=>{this.running=undefined;});await this.running;return Response.json({checked:true});}
  return new Response('Not found',{status:404});
 }
 private async renewWatch(){
  if(this.env.LARK_ALERTS_ENABLED!=='true')return;
  const configured=(this.env.ALERT_WATCH_SYMBOLS??this.env.SYMBOLS).split(',').map(s=>s.trim()).filter(Boolean);
  const startedAt=Date.now();
  try{
   const {comparisons}=await instrumentUniverse(this.env);
   const groups=comparisons.filter(c=>c.members.some(m=>m.source==='lexapp'));
   const selected=groups.filter(c=>configured.includes('*')||configured.includes(c.code)||configured.includes(c.id));
   if(!selected.length)throw Error('No matching alert contracts');
   const sources=new Set(selected.flatMap(g=>g.members.map(m=>m.source)));
   const results=new Map<string,Record<string,string>>();
   await Promise.all([...sources].map(async source=>{
    const targets=selected.flatMap(g=>g.members.filter(m=>m.source===source).map(m=>({symbol:g.id,nativeSymbol:m.nativeSymbol})));
    try{
     const lex=source==='lexapp';
     const control=lex?this.env.LEXAPP_CATALOG.get(this.env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)):
      this.env.METAAPI.get(this.env.METAAPI.idFromName(providerObjectName(this.env,source)));
     const ensured=await control.fetch(providerUrl('/ensure',source),{method:'POST',signal:AbortSignal.timeout(15000)});
     if(!ensured.ok||!(await ensured.json<{enabled:boolean}>()).enabled)throw Error('Source disabled');
     const lookup=await this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all')).fetch('https://contracts/lookup-many',{
      method:'POST',body:JSON.stringify({source,symbols:targets.map(t=>t.nativeSymbol)}),signal:AbortSignal.timeout(20000)});
     if(!lookup.ok)throw Error('Missing catalog');
     const rows=new Map((await lookup.json<Contract[]>()).map(row=>[row.symbol,row]));
     const stream=lex?this.env.LEXAPP_STREAM.get(this.env.LEXAPP_STREAM.idFromName(LEXAPP_OBJECT_NAME)):
      this.env.METAAPI_STREAM.get(this.env.METAAPI_STREAM.idFromName(providerObjectName(this.env,source)));
     const response=await stream.fetch(providerUrl('/background-watch',source),{method:'POST',signal:AbortSignal.timeout(20000),
      body:JSON.stringify(targets.map(t=>({symbol:t.symbol,row:rows.get(t.nativeSymbol)})))});
     if(!response.ok)throw Error('Watch failed');
     results.set(source,await response.json<Record<string,string>>());
    }catch{results.set(source,{});}
   }));
   const symbols=selected.map(g=>({symbol:g.code,members:g.members.map(m=>({source:m.source,phase:results.get(m.source)?.[g.id]??'error'}))}));
   await this.ctx.storage.put('backgroundWatch',{startedAt,updatedAt:Date.now(),symbols});
  }catch{
   const previous=await this.ctx.storage.get<object>('backgroundWatch');
   await this.ctx.storage.put('backgroundWatch',{...previous,startedAt,error:'后台续订失败，下一轮重试'});
   throw Error('Background watch renewal failed');
  }
 }
 private saveEvent(event:AlertEvent){this.ctx.storage.sql.exec('INSERT INTO alert_events VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload WHERE alert_events.at!=excluded.at OR alert_events.payload!=excluded.payload',event.id,event.at,JSON.stringify(event));}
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
  const app=health[0],now=Date.now();
  if(!incomplete)this.quotes.retain(new Set((app?.targets??[]).map((t:{symbol:string})=>t.symbol)));
  const quoteRows=await Promise.all((app?.targets??[]).map(async (t:{symbol:string})=>{
   return (await this.quotes.latest(t.symbol,now)).filter(q=>enabled.has(q.source));
  }).map((read:Promise<any[]>)=>read.catch(()=>{incomplete=true;return [];})));
  const background=await this.ctx.storage.get<{symbols?:{symbol:string}[]}>('backgroundWatch');
  const backgroundCodes=new Set(background?.symbols?.map(s=>s.symbol));
  const watched=new Set<string>((app?.targets??[]).map((t:{symbol:string})=>t.symbol));
  const observationsNow=observations(health,now,quoteRows.flat()),seen=new Set(observationsNow.map(o=>o.key));
  this.ctx.storage.transactionSync(()=>{
   const changes:AlertEvent[]=[];
   for(const observation of observationsNow){
    const stored=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM incidents WHERE key=?',observation.key)][0];
    const {incident,event}=transition(stored?JSON.parse(stored.payload):undefined,observation,now);
    // Healthy/unknown inactive conditions have no timer or open incident to
    // recover. Persist only candidates and active incidents, including their
    // observation clocks; recovery events are still recorded below.
    if(incident.active||incident.firstBadAt!==undefined)this.ctx.storage.sql.exec('INSERT INTO incidents VALUES(?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload WHERE incidents.payload!=excluded.payload',incident.key,JSON.stringify(incident));
    else if(stored)this.ctx.storage.sql.exec('DELETE FROM incidents WHERE key=?',observation.key);
    if(event)changes.push(event);
   }
   // An expired watch lease is no longer monitored. Do not send a false
   // recovery notice or retain candidate anomalies for an inactive instrument.
   for(const stored of this.ctx.storage.sql.exec<{key:string,payload:string}>('SELECT key,payload FROM incidents')){
    if(seen.has(stored.key))continue;
    const symbol=alertSymbol(stored.key);
    if(stored.key.startsWith(ALERT_RULE_VERSION)&&app?.enabled!==false&&(watched.has(symbol)||backgroundCodes.has(alertDisplayText(symbol))||(incomplete&&!app?.targets))){
     // A missing quote or failed health read interrupts recovery confirmation.
     const incident=JSON.parse(stored.payload) as Incident;
     delete incident.firstBadAt;
     delete incident.healthyAt;
     const payload=JSON.stringify(incident);
     if(!incident.active)this.ctx.storage.sql.exec('DELETE FROM incidents WHERE key=?',stored.key);
     else if(payload!==stored.payload)this.ctx.storage.sql.exec('UPDATE incidents SET payload=? WHERE key=?',payload,stored.key);
    }else{
     this.ctx.storage.sql.exec('DELETE FROM incidents WHERE key=?',stored.key);
    }
   }
   this.updateEpisodes(changes,now,watched,backgroundCodes,app?.enabled!==false&&!incomplete,observationsNow);
  });
  if(!this.capturing){
   this.capturing=this.captureWindows().finally(()=>{this.capturing=undefined;});
   this.ctx.waitUntil(this.capturing);
  }
  await this.ctx.storage.put({lastCheckAt:now,lastCheckError:incomplete?'部分行情读取失败，对应偏离判断暂停':null});await this.deliver();
 }
 private async captureWindows(){
  const sql=this.ctx.storage.sql;
  for(const job of sql.exec<{id:string;at:number;symbol:string}>('SELECT id,at,symbol FROM alert_recordings WHERE ready=0 AND at>? ORDER BY at LIMIT 8',Date.now()-120000).toArray()){
   try{
    const quotes=this.env.QUOTES.get(this.env.QUOTES.idFromName(job.symbol));
    const r=await quotes.fetch('https://quotes/record',{method:'POST',body:JSON.stringify(job)});
    if(!r.ok)continue;
    sql.exec('UPDATE alert_recordings SET ready=1 WHERE id=?',job.id);
    const sources=(JSON.parse(this.env.SOURCES) as {id:string}[]).filter(s=>usesMetaRpc(this.env,s.id));
    this.ctx.waitUntil(Promise.all(sources.map(async({id})=>{
     try{
      const stream=this.env.METAAPI_STREAM.get(this.env.METAAPI_STREAM.idFromName(providerObjectName(this.env,id)));
      const response=await stream.fetch(providerUrl('/diagnostics',id)+'&'+new URLSearchParams({comparison:job.symbol}));
      return await response.json();
     }catch{return {source:id,errors:['未取得终端诊断']};}
    })).then(data=>{sql.exec('UPDATE alert_recordings SET diagnostics=? WHERE id=?',JSON.stringify(data),job.id);}));
   }catch{/* Retry registration at the next check while the pre-event history is available. */}
  }
 }
 private updateEpisodes(changes:AlertEvent[],now:number,watched:Set<string>,background:Set<string>,complete:boolean,observed:ReturnType<typeof observations>){
  const sql=this.ctx.storage.sql;
  const episodes=new Map([...sql.exec<{symbol:string;payload:string}>('SELECT symbol,payload FROM symbol_episodes')]
   .map(row=>[row.symbol,JSON.parse(row.payload) as SymbolEpisode]));
  const active=new Map<string,Incident[]>();
  for(const row of sql.exec<{payload:string}>("SELECT payload FROM incidents WHERE json_extract(payload,'$.active')=1")){
   const incident:Incident=JSON.parse(row.payload),symbol=alertSymbol(incident.key);
   if(!active.has(symbol))active.set(symbol,[]);
   active.get(symbol)!.push(incident);
  }
  const bySymbol=new Map<string,AlertEvent[]>();
  for(const event of changes){
   const symbol=alertSymbol(event.key);
   if(!bySymbol.has(symbol))bySymbol.set(symbol,[]);
   bySymbol.get(symbol)!.push(event);
  }
  for(const symbol of new Set([...episodes.keys(),...active.keys(),...bySymbol.keys()])){
   const events=bySymbol.get(symbol)??[],ongoing=active.get(symbol)??[];
   let episode=episodes.get(symbol);
   const before=JSON.stringify(episode);
   const opening=events.find(e=>e.kind==='alert');
   // Adopt already-open alerts at rollout without repeating their opening message.
   const inherited=ongoing.some(i=>!events.some(e=>e.kind==='alert'&&e.key===i.key))||events.some(e=>e.kind==='recovery');
   const notifyOpening=!episode&&!inherited&&opening;
   if(!episode){
    const starts=[...ongoing.map(i=>i.startedAt??i.openedAt??now),...events.map(e=>e.since)];
    episode={id:opening?.id??crypto.randomUUID(),since:Math.min(...starts),conditions:[]};
   }
   episode.conditions=[...new Set([...episode.conditions,...ongoing.map(i=>i.condition),...events.map(e=>e.condition)])];
   if(notifyOpening){
    sql.exec('DELETE FROM alert_recordings WHERE at<?',now-7*86400000);
    sql.exec('INSERT OR IGNORE INTO alert_recordings(id,symbol,at) VALUES(?,?,?)',episode.id,symbol,now);
   }
   for(const event of events){
    event.episodeId=episode.id;
    if(event===notifyOpening)event.items=episode.conditions.filter(c=>c!==event.condition);
    else event.detailOnly=true;
    this.saveEvent(event);
   }
   if(ongoing.length)delete episode.quietSince;
   else if(events.some(e=>e.kind==='recovery'))episode.quietSince=now;
   if((!ongoing.length&&episode.quietSince===undefined) || (complete&&!watched.has(symbol)&&!background.has(alertDisplayText(symbol)))){
    sql.exec('DELETE FROM symbol_episodes WHERE symbol=?',symbol);
    continue;
   }
   // End only on an observable check, after all individual recoveries and the quiet window.
   const checks=observed.filter(o=>alertSymbol(o.key)===symbol);
   const canClose=episode.conditions.every(c=>checks.some(o=>o.condition===c&&o.bad===false))&&!checks.some(o=>o.bad===true);
   if(watched.has(symbol)&&canClose&&episode.quietSince!==undefined&&now-episode.quietSince>=SYMBOL_QUIET_MS){
    this.saveEvent({id:crypto.randomUUID(),episodeId:episode.id,source:'lexapp',name:'Lex App ws',kind:'recovery',
     key:ALERT_RULE_VERSION+'symbol:'+symbol,condition:alertDisplayText(symbol)+' 行情恢复',items:episode.conditions,
     at:now,since:episode.since,quietSince:episode.quietSince,attempts:0,nextAt:now});
    sql.exec('DELETE FROM symbol_episodes WHERE symbol=?',symbol);
   }else if(JSON.stringify(episode)!==before){
    sql.exec('INSERT INTO symbol_episodes VALUES(?,?) ON CONFLICT(symbol) DO UPDATE SET payload=excluded.payload',symbol,JSON.stringify(episode));
   }
  }
 }
 private deliver(){
  this.delivering??=this.flushDelivery().finally(()=>{this.delivering=undefined;});
  return this.delivering;
 }
 private async flushDelivery(){
  this.ctx.storage.sql.exec("DELETE FROM alert_events WHERE json_extract(payload,'$.deliveredAt') IS NULL AND json_extract(payload,'$.detailOnly') IS NOT 1 AND (json_extract(payload,'$.at') < ? OR (json_extract(payload,'$.key') NOT LIKE ? AND json_extract(payload,'$.key') != 'test'))",Date.now()-60000,ALERT_RULE_VERSION+'%');
  if(this.env.LARK_ALERTS_ENABLED!=='true'||!this.configured())return;
  const enabled=new Set((JSON.parse(this.env.SOURCES) as {id:string}[]).map(s=>s.id));
  const pending=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events ORDER BY at')].map(r=>JSON.parse(r.payload) as AlertEvent).filter(e=>!e.deliveredAt&&!e.detailOnly&&(e.source==='monitor'||enabled.has(e.source)));
  for(const event of pending.slice(0,10)){
   if(event.nextAt>Date.now())continue;
   try{const body=await larkMessage(event,this.env.LARK_SIGNING_SECRET);const r=await fetch(webhookUrl(this.env.LARK_WEBHOOK_URL!),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'manual'});if(!r.ok){await r.body?.cancel();throw Error('Lark HTTP '+r.status);}const response=await r.json() as {code?:number;StatusCode?:number};if((response.code??response.StatusCode)!==0)throw Error('Lark rejected message');event.deliveredAt=Date.now();event.error=undefined;}
   catch{event.attempts++;event.error='Lark 消息未确认送达，等待重试';event.nextAt=Date.now()+Math.min(900000,10000*2**Math.min(event.attempts,7));}
   this.saveEvent(event);
  }
  const remaining=[...this.ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM alert_events')].map(r=>JSON.parse(r.payload) as AlertEvent).filter(e=>!e.deliveredAt&&!e.detailOnly&&(e.source==='monitor'||enabled.has(e.source)));
  if(remaining.length)await this.ctx.storage.setAlarm(Math.max(Date.now()+1000,Math.min(Date.now()+5000,...remaining.map(e=>e.nextAt))));else if(this.env.LARK_ALERTS_ENABLED==='true')await this.ctx.storage.setAlarm(Date.now()+5000);else await this.ctx.storage.deleteAlarm();
  this.ctx.storage.sql.exec("DELETE FROM alert_events WHERE id IN (SELECT id FROM alert_events WHERE json_extract(payload,'$.deliveredAt') IS NOT NULL OR json_extract(payload,'$.detailOnly')=1 ORDER BY at DESC LIMIT -1 OFFSET 200)");
 }
 async alarm(){if(!this.running)this.running=this.check().finally(()=>{this.running=undefined;});try{await this.running;}finally{if(this.env.LARK_ALERTS_ENABLED==='true'&&await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+5000);}}
}
