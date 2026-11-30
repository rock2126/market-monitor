import {LEXAPP_OBJECT_NAME} from './lexapp-settings';
import {QuotePublisher} from '../quote-publisher';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../env';
import type {Contract} from '../contracts';
import type {Tick} from '../model';
import {comparisonIdentity} from './comparison-model';
import {LexAppClient} from './lexapp-client';
import {appSpecification,appTick} from './lexapp-model';
interface Target {symbol:string;nativeSymbol:string;instrumentId:string;row:Contract;until:number;lastTime?:number;lastReceivedAt?:number;lastEventId?:string;sourceStale?:boolean;marketStatus?:string;epoch?:number;sequence?:number;error?:string}
interface State {enabled:boolean;phase:string;message:string;reconnects:number;quoteCount:number;rejected:number;lastQuoteAt?:number;lastReceivedAt?:number;lastPacketAt?:number;connectedAt?:number;retryAt?:number;failures:number}
type Progress=Pick<Target,'instrumentId'|'lastTime'|'lastReceivedAt'|'lastEventId'|'sourceStale'|'marketStatus'|'epoch'|'sequence'|'error'>;
export class LexAppStreamRoom extends DurableObject<Env>{
 private publisher=new QuotePublisher(this.env.QUOTES);
 private state:State={enabled:false,phase:'idle',message:'选择品种后接收 App TICKER 推送',reconnects:0,quoteCount:0,rejected:0,failures:0};
 private targets=new Map<string,Target>();private ws?:WebSocket;private opening?:Promise<void>;private generation=0;private subscribed=new Set<string>();private lastPing=0;
 private queues=new Map<string,{ticks:Tick[];running:boolean}>();
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS app_targets (symbol TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS app_stream_snapshot (id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL)');
  ctx.blockConcurrencyWhile(async()=>{
   const saved=ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM app_stream_snapshot WHERE id=1').toArray()[0];
   const snapshot=saved?JSON.parse(saved.payload) as {state:State;progress:[string,Progress][]}:undefined;
   this.state=snapshot?.state??await ctx.storage.get<State>('state')??this.state;
   const progress=new Map(snapshot?.progress??[]);
   this.targets=new Map([...ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM app_targets')].map(r=>{
    const t=JSON.parse(r.payload) as Target,p=progress.get(t.symbol);
    return [t.symbol,p?.instrumentId===t.instrumentId?{...t,...p}:t];
   }));
  });
 }
 private active(){return [...this.targets.values()].filter(t=>t.until>Date.now());}
 private connected(){return this.ws?.readyState===1;}
 private status(target?:Target){return {...this.state,source:'lexapp',configured:Boolean(this.env.LEXAPP_API_URL&&this.env.LEXAPP_WS_URL),transport:'Lex App WebSocket',streaming:true,upstreamMerged:true,connected:this.connected(),activeSymbols:new Set(this.active().map(t=>t.instrumentId)).size,
  symbolErrors:Object.fromEntries(this.active().filter(t=>t.error).map(t=>[t.symbol,t.error])),
  ...(target?{symbol:target.symbol,nativeSymbol:target.nativeSymbol,lastQuoteAt:target.lastTime,lastReceivedAt:target.lastReceivedAt,leaseUntil:target.until,phase:target.error?'error':target.lastTime?(target.sourceStale||Date.now()-target.lastTime>10000?'stale':this.connected()?'live':'connecting'):this.state.phase,
   message:target.error??(target.sourceStale?'App 源端标记过期，保留报价与时间并暂停偏离计算':this.state.message)}:{})};}
 private async store(){
  this.ctx.storage.transactionSync(()=>{
   const sql=this.ctx.storage.sql;
   const progress:[string,Progress][]=[];
   // Stable subscription identity is independent of the high-frequency cursors.
   // One atomic snapshot preserves every cursor without N writes per heartbeat.
   sql.exec('DELETE FROM app_targets WHERE symbol NOT IN (SELECT value FROM json_each(?))',JSON.stringify([...this.targets.keys()]));
   for(const t of this.targets.values()){
    const {lastTime,lastReceivedAt,lastEventId,sourceStale,marketStatus,epoch,sequence,error,...subscription}=t;
    progress.push([t.symbol,{instrumentId:t.instrumentId,lastTime,lastReceivedAt,lastEventId,sourceStale,marketStatus,epoch,sequence,error}]);
    sql.exec('INSERT INTO app_targets VALUES(?,?) ON CONFLICT(symbol) DO UPDATE SET payload=excluded.payload WHERE app_targets.payload!=excluded.payload',t.symbol,JSON.stringify(subscription));
   }
   const snapshot=JSON.stringify({state:this.state,progress});
   sql.exec('INSERT INTO app_stream_snapshot VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE app_stream_snapshot.payload!=excluded.payload',snapshot);
  });
  // Keep the old lifecycle key current for a rollback to the previous build.
  // Per-symbol progress remains in the atomic SQL snapshot above.
  await this.ctx.storage.put('state',this.state);
 }
 async fetch(request:Request){
  const url=new URL(request.url);
  if(url.pathname==='/health')return Response.json({...this.status(),targets:this.active().map(t=>({symbol:t.symbol,lastQuoteAt:t.lastTime,lastReceivedAt:t.lastReceivedAt,sourceStale:t.sourceStale,marketStatus:t.marketStatus}))});
  if(url.pathname==='/status')return Response.json(this.status(this.targets.get(url.searchParams.get('symbol')??'')),{headers:{'Cache-Control':'no-store'}});
  if(url.pathname==='/reset'&&request.method==='POST'){
   const symbols=[...this.targets.keys()],clearedTargets=this.targets.size;
   this.disconnect();this.targets.clear();this.queues.clear();
   this.publisher.closeAll();
   this.state={enabled:false,phase:'stopped',message:'旧 App 订阅已清除，等待新合约目录',reconnects:0,quoteCount:0,rejected:0,failures:0};
   await this.ctx.storage.deleteAlarm();await this.store();return Response.json({ok:true,symbols,clearedTargets});
  }
  if(url.pathname==='/stop'&&request.method==='POST'){this.state.enabled=false;this.state.phase='stopped';this.state.message='App 实时订阅已停止';this.disconnect();this.publisher.closeAll();await this.ctx.storage.deleteAlarm();await this.store();return Response.json({ok:true});}
  if(url.pathname==='/background-watch'&&request.method==='POST'){
   const watches=await request.json() as {symbol:string;row?:Contract}[];
   const catalog=await this.env.LEXAPP_CATALOG.get(this.env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/status');
   if(!catalog.ok||!(await catalog.json<{enabled:boolean}>()).enabled)return new Response('Source stopped',{status:409});
   const until=Date.now()+300000,phases:Record<string,string>={};
   for(const {symbol,row} of watches){
    const id=(row?.raw as Record<string,unknown>)?.instrumentId;
    if(!row||row.source!=='lexapp'||typeof id!=='string'||comparisonIdentity(appSpecification(row),'lexapp')?.id!==symbol)continue;
    let t=this.targets.get(symbol);
    if(!t||t.instrumentId!==id){
     if(this.active().length>=200&&!t)continue;
     this.queues.delete(symbol);this.publisher.close(symbol);t={symbol,nativeSymbol:row.symbol,instrumentId:id,row,until};this.targets.set(symbol,t);
    }
    t.row=row;t.until=until;phases[symbol]=t.error?'error':'subscribed';
   }
   this.state.enabled=true;await this.store();
   if(this.connected())this.subscribe();else this.ctx.waitUntil(this.connectStream());
   if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1000);
   return Response.json(phases);
  }
  if(url.pathname!=='/watch'||request.method!=='POST')return new Response('Not found',{status:404});
  const catalog=await(await this.env.LEXAPP_CATALOG.get(this.env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/status')).json() as {enabled:boolean};
  if(!catalog.enabled)return Response.json({phase:'stopped',message:'App 来源已停止'});
  const {symbol,nativeSymbol,comparison=false}=await request.json() as {symbol:string;nativeSymbol:string;comparison?:boolean};
  if(typeof symbol!=='string'||symbol.length>128||typeof nativeSymbol!=='string'||nativeSymbol.length>100)return new Response('Invalid symbol',{status:400});
  let target=this.targets.get(symbol);
  if(target&&target.nativeSymbol!==nativeSymbol)return new Response('Mapping changed',{status:409});
  const response=await this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all')).fetch('https://contracts/lookup?'+new URLSearchParams({source:'lexapp',symbol:nativeSymbol}));
  if(!response.ok){
   if(target){this.targets.delete(symbol);this.queues.delete(symbol);this.publisher.close(symbol);this.subscribe();await this.store();}
   return Response.json({phase:'connecting',message:'等待 App 合约目录同步'});
  }
  const row=await response.json() as Contract,raw=row.raw as Record<string,unknown>;
  if(typeof raw?.instrumentId!=='string'||(comparison?comparisonIdentity(appSpecification(row),'lexapp')?.id!==symbol:symbol!=='lexapp:'+nativeSymbol))return new Response('Invalid App mapping',{status:409});
  if(target&&target.instrumentId!==raw.instrumentId){
   this.targets.delete(symbol);this.queues.delete(symbol);this.publisher.close(symbol);target=undefined;
  }
  if(target)target.row=row;
  if(!target){
   if(new Set(this.active().map(t=>t.instrumentId)).size>=200&&!this.active().some(t=>t.instrumentId===raw.instrumentId))return new Response('App subscription limit reached',{status:429});
   target={symbol,nativeSymbol,instrumentId:raw.instrumentId,row,until:Date.now()+90000};this.targets.set(symbol,target);
  }
  target.until=Math.max(target.until,Date.now()+90000);this.state.enabled=true;await this.store();
  if(this.connected())this.subscribe();else this.ctx.waitUntil(this.connectStream());
  if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1000);
  return Response.json(this.status(target));
 }
 private disconnect(){this.generation++;const old=this.ws;this.ws=undefined;this.subscribed.clear();try{old?.close(1000,'Reconnect');}catch{/* Already closed. */}}
 private retry(){this.state.failures++;this.state.retryAt=Date.now()+Math.min(60000,1000*2**Math.min(this.state.failures,6))+Math.floor(Math.random()*500);this.state.phase='connecting';this.state.message='App 连接中断，重新申请 Ticket 后重连';this.disconnect();}
 private send(body:Record<string,unknown>){if(this.connected())this.ws!.send(JSON.stringify(body));}
 private subscribe(){
  const ids=[...new Set(this.active().map(t=>t.instrumentId))];
  const removed=[...this.subscribed].filter(id=>!ids.includes(id));
  for(let i=0;i<removed.length;i+=20)this.send({action:'UNSUBSCRIBE',channel:'TICKER',instrumentIds:removed.slice(i,i+20)});
  for(const id of removed)this.subscribed.delete(id);
  const missing=ids.filter(id=>!this.subscribed.has(id));
  for(let i=0;i<missing.length;i+=20){const batch=missing.slice(i,i+20);this.send({action:'SUBSCRIBE',channel:'TICKER',instrumentIds:batch,requestId:crypto.randomUUID()});for(const id of batch)this.subscribed.add(id);}
 }
 private async connectStream(){
  if(this.opening)return this.opening;
  if(this.connected()||!this.state.enabled||!this.active().length||Date.now()<(this.state.retryAt??0))return;
  this.opening=this.open();try{await this.opening;}finally{this.opening=undefined;}
 }
 private async open(){
  this.disconnect();const generation=this.generation;this.state.phase='connecting';this.state.message='正在连接 App TICKER 推送';
  try{
   const url=await new LexAppClient(this.env).ticketUrl();
   if(generation!==this.generation||!this.state.enabled)return;
   const handshake=new AbortController(),timer=setTimeout(()=>handshake.abort(),15000);let response:Response;
   try{response=await fetch(url,{headers:{Upgrade:'websocket'},signal:handshake.signal});}finally{clearTimeout(timer);}
   const socket=response.webSocket;if(!socket){await response.body?.cancel();throw Error('App WebSocket upgrade failed');}
   socket.accept();if(generation!==this.generation||!this.state.enabled){socket.close();return;}
   this.ws=socket;this.state.connectedAt=Date.now();this.state.lastPacketAt=Date.now();this.state.reconnects++;this.state.failures=0;this.state.retryAt=undefined;
   socket.addEventListener('message',event=>{
    if(generation!==this.generation)return;
    const received=Date.now();this.state.lastPacketAt=received;
    try{const text=typeof event.data==='string'?event.data:new TextDecoder().decode(event.data);if(text.length>65536)throw Error('Frame too large');this.handle(JSON.parse(text),received);}catch{this.state.rejected++;}
   });
   socket.addEventListener('close',()=>{if(generation===this.generation)this.retry();});
   socket.addEventListener('error',()=>{if(generation===this.generation)this.retry();});
   this.state.phase='connected';this.state.message='App TICKER 推送已连接（源端合并更新）';this.lastPing=Date.now();this.subscribe();await this.store();
  }catch{
   if(generation===this.generation){this.retry();await this.store();}
  }
 }
 private handle(message:Record<string,any>,received:number){
  if(message.type==='ACK'||message.type==='PONG')return;
  if(message.type==='ERROR'){
   const reason=typeof message.code==='string'?message.code.replace(/[^A-Z_]/g,''):'UPSTREAM_ERROR';
   for(const t of this.active())if(!message.instrumentId||t.instrumentId===message.instrumentId){t.error='App 订阅错误：'+reason;this.subscribed.delete(t.instrumentId);}return;
  }
  if(message.type!=='TICKER')return;
  for(const t of this.active().filter(t=>t.instrumentId===message.instrumentId)){
   try{
    const tick=appTick(message,t.row,t.symbol,received);
    if(tick.eventId===t.lastEventId||tick.time<(t.lastTime??0))continue;
    if(message.sourceEpoch!=null||message.sourceSequence!=null){
     if(!Number.isSafeInteger(message.sourceEpoch)||!Number.isSafeInteger(message.sourceSequence)||message.sourceEpoch<0||message.sourceSequence<0)throw Error('Invalid cursor');
     if(t.epoch!=null&&(message.sourceEpoch<t.epoch||message.sourceEpoch===t.epoch&&message.sourceSequence<=(t.sequence??-1)))continue;
     t.epoch=message.sourceEpoch;t.sequence=message.sourceSequence;
    }
    t.lastTime=tick.time;t.lastReceivedAt=received;t.lastEventId=tick.eventId;t.sourceStale=message.stale||message.marketStatus==='STALE';t.marketStatus=message.marketStatus;t.error=undefined;
    let queue=this.queues.get(t.symbol);if(!queue){queue={ticks:[],running:false};this.queues.set(t.symbol,queue);}
    if(queue.ticks.length>=5000){this.state.rejected++;t.error='App 报价写入积压，等待恢复';continue;}
    queue.ticks.push(tick);this.publish(t.symbol,queue);
   }catch{t.error='App 报价身份、精度或时间校验失败';this.state.rejected++;}
  }
 }
 private publish(symbol:string,queue:{ticks:Tick[];running:boolean}){
  if(queue.running||!this.state.enabled||this.queues.get(symbol)!==queue)return;queue.running=true;
  this.ctx.waitUntil((async()=>{
   try{while(queue.ticks.length&&this.state.enabled&&this.queues.get(symbol)===queue){
    const batch=queue.ticks.splice(0,200);
    try{await this.publisher.send(symbol,batch);
     if(this.queues.get(symbol)!==queue)return;
     const last=batch.at(-1)!;this.state.quoteCount+=batch.length;this.state.lastQuoteAt=Math.max(this.state.lastQuoteAt??0,last.time);this.state.lastReceivedAt=Math.max(this.state.lastReceivedAt??0,last.received);
    }catch{if(this.queues.get(symbol)===queue)queue.ticks.unshift(...batch);break;}
   }}finally{queue.running=false;if(!queue.ticks.length&&this.queues.get(symbol)===queue)this.queues.delete(symbol);}
  })());
 }
 async alarm(){
  if(!this.state.enabled)return;
  let reschedule=true;
  try{
   for(const [id,t] of this.targets)if(t.until<Date.now()){this.targets.delete(id);this.queues.delete(id);this.publisher.close(id);}
   if(!this.active().length){reschedule=false;this.disconnect();this.publisher.closeAll();this.state.phase='idle';this.state.message='选择品种后接收 App TICKER 推送';return;}
   if(this.connected()&&Date.now()-(this.state.lastPacketAt??0)>60000)this.retry();
   if(!this.connected())await this.connectStream();
   if(this.connected()){this.subscribe();if(Date.now()-this.lastPing>20000){this.send({action:'PING'});this.lastPing=Date.now();}}
   for(const [symbol,queue] of this.queues)this.publish(symbol,queue);
  }finally{await this.store();if(this.state.enabled&&reschedule)await this.ctx.storage.setAlarm(Date.now()+5000);}
 }
}
export class LexAppLiveRoom extends LexAppStreamRoom {}
