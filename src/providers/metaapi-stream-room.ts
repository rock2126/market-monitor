import type {Contract} from '../contracts';
import {QuotePublisher} from '../quote-publisher';
import {MetaRpcClient,usesMetaRpc,RpcFailure,rpcFailure,connectionFields} from './metarpc';
import {DurableObject} from 'cloudflare:workers';
import type {Env} from '../env';
import {parseTick} from '../model';
import {MetaApiClient} from './metaapi-client';
import {activeMetaApiSource,providerSettings,providerObjectName,providerUrl} from './metaapi-settings';
import {comparisonIdentity} from './comparison-model';
import {exnessInstrumentCatalog,normalizeMetaApiPrice,type MetaApiSpecification} from './metaapi-model';
import {streamUrl,streamRequest,decodeStreamEvent} from './metaapi-stream-protocol';
interface Target {symbol:string;nativeSymbol:string;comparison:boolean;until:number;permanent:boolean;spec:MetaApiSpecification;error?:string;lastQuoteAt?:number;lastReceivedAt?:number;lastEventId?:string}
interface StreamState {backgroundPlanned?:number;rpcError?:{code:string;retryAt:number;at:number};source?:string;enabled:boolean;phase:string;message:string;lastPacketAt?:number;lastQuoteAt?:number;lastReceivedAt?:number;connectedAt?:number;quoteCount:number;reconnects:number;brokerConnected?:boolean;identityVerified?:boolean;upstreamIntervalMs?:number;downgraded?:boolean;instanceIndex?:number}
// One outbound streaming connection per broker account. Quotes are never polled.
export class MetaApiStreamRoom extends DurableObject<Env>{
 private publisher=new QuotePublisher(this.env.QUOTES);
 private state:StreamState={enabled:false,phase:'idle',message:'等待实时行情订阅',quoteCount:0,reconnects:0};
 private targets=new Map<string,Target>();private ws?:WebSocket;private opening?:Promise<void>;private serial=Promise.resolve();
 private session='';private index=-1;private generation=0;private lastEnvelope=-1;private pingInterval=30000;private lastPing=0;private lastRefresh=0;
 private ready=false;private pending=new Map<string,{type:string;native?:string;at:number}>();private subscribed=new Set<string>();
 private synchronizedHosts=new Set<string>();
 private deliveries=new Map<Target,{ticks:ReturnType<typeof parseTick>[];running:boolean;retryAt:number}>();
 constructor(ctx:DurableObjectState,env:Env){super(ctx,env);ctx.blockConcurrencyWhile(async()=>{
  this.state=await ctx.storage.get<StreamState>('state')??this.state;
  this.targets=new Map(await ctx.storage.get<[string,Target][]>('targets')??[]);
 });}
 private get source(){return this.state.source??'exness';}
 private get settings(){return providerSettings(this.env,this.source);}
 private get rpc(){return usesMetaRpc(this.env,this.source);}
 private rpcOffset=0;
 private stateWs?:WebSocket;
 private nextStateAttempt=0;
 private stateSample?:ReturnType<typeof connectionFields>&{at:number};
 private async watchConnection(){
  if(this.stateWs?.readyState===1||Date.now()<this.nextStateAttempt)return;
  this.nextStateAttempt=Date.now()+60000;
  const generation=this.generation,client=new MetaRpcClient(this.env,this.source);
  try{
   const ws=await client.stateSocket();ws.accept();
   if(generation!==this.generation){ws.close();return;}
   this.stateWs=ws;
   ws.addEventListener('message',event=>{
    try{
     const d=JSON.parse(typeof event.data==='string'?event.data:new TextDecoder().decode(event.data)).data;
     if(ws===this.stateWs&&d?.id===client.terminal.id)this.stateSample={...connectionFields(d),at:Date.now()};
    }catch{/* REST snapshot remains available. */}
   });
  }catch{/* Retry independently of the quote stream. */}
 }
 private rememberFailure(err:RpcFailure){
  const at=Date.now();this.state.rpcError={code:err.code,at,retryAt:at+(err.retryAfterSeconds??5)*1000};
 }
 private async diagnostics(symbol:string,comparison:string){
  const client=new MetaRpcClient(this.env,this.source);
  const read=async(path:string,params:Record<string,string>)=>{
   try{return await client.call(path,params);}
   catch(e){return {error:e instanceof RpcFailure?e.message:'查询失败'};}
  };
  const target=this.targets.get(comparison)??this.active().find(t=>t.nativeSymbol===symbol);
  const native=symbol||target?.nativeSymbol;
  const [state,count,sync]=await Promise.all([read('/ConnectState',{}),read('/SymbolsTotal',{mode:'true'}),
   native?read('/SymbolIsSynchronized',{symbol:native}):Promise.resolve(null)]);
  return {source:this.source,symbol:native??null,...connectionFields(state),stateEvent:this.stateSample??null,
   synchronized:sync?.synchronized??null,lastTickReceived:target?.lastReceivedAt??null,planned:this.state.backgroundPlanned??null,
   active:this.publicState().activeSymbols,marketWatch:count.total??null,defaultLimit:50,streamConnected:this.ready,
   lastSubscriptionError:this.state.rpcError??null,errors:[state.error,count.error,sync?.error].filter(Boolean),checkedAt:Date.now()};
 }
 private get instance(){return this.state.instanceIndex??1;}
 private store(){return this.ctx.storage.put({state:this.state,targets:[...this.targets]});}
 private active(){return [...this.targets.values()].filter(t=>t.permanent||t.until>Date.now());}
 private publicState(){return {...this.state,implementation:'stream-v5',instanceIndex:this.instance,transport:this.rpc?'MetaRPC WebSocket':'MetaApi WebSocket',streaming:true,connected:this.ready&&this.ws?.readyState===1,
  activeSymbols:new Set(this.active().map(t=>t.nativeSymbol)).size,requestedIntervalMs:0,perTickEnabled:this.state.upstreamIntervalMs===0&&!this.state.downgraded,
  symbolErrors:Object.fromEntries(this.active().filter(t=>t.error).map(t=>[t.symbol,t.error]))};}
 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url),source=url.searchParams.get('source')??this.source;
  if(!activeMetaApiSource(this.env,source)||this.state.source&&this.state.source!==source)return new Response('Invalid provider',{status:409});
  this.state.source=source;
  if(url.pathname==='/diagnostics'&&this.rpc)return Response.json(await this.diagnostics(url.searchParams.get('native')??'',url.searchParams.get('comparison')??''));
  if(url.pathname==='/health')return Response.json({...this.publicState(),targets:this.active().map(t=>({symbol:t.symbol,lastQuoteAt:t.lastQuoteAt,lastReceivedAt:t.lastReceivedAt}))});
  if(url.pathname==='/status'){
   const target=url.searchParams.get('symbol');
   if(target){const t=this.targets.get(target);return Response.json({...this.publicState(),symbol:target,nativeSymbol:t?.nativeSymbol,leaseUntil:t?.until,lastQuoteAt:t?.lastQuoteAt,lastReceivedAt:t?.lastReceivedAt,
    phase:t?.error?'error':t?.lastQuoteAt?(Date.now()-t.lastQuoteAt>10000?'stale':this.ready?'live':this.state.phase):this.state.phase,
    message:t?.error??(t?.lastQuoteAt&&Date.now()-t.lastQuoteAt>10000?'源端报价已过期，等待新推送':this.state.message)});}
   return Response.json(this.publicState());
  }
  if(['/stop','/reset'].includes(url.pathname)&&request.method==='POST'){
   const symbols=[...this.targets.keys()];
   this.state.enabled=false;this.state.phase='stopped';this.state.message='实时订阅已停止';this.disconnect();
   this.publisher.closeAll();
   if(url.pathname==='/reset'){
    this.targets.clear();this.deliveries.clear();
    this.state={source,enabled:false,phase:'stopped',message:'等待新账户真实行情',quoteCount:0,reconnects:0};
   }
   await this.ctx.storage.deleteAlarm();await this.store();return Response.json({ok:true,symbols});
  }
  if(url.pathname==='/background-watch'&&request.method==='POST'){
   const watches=await request.json() as {symbol:string;row?:Contract}[];
   const provider=await this.env.METAAPI.get(this.env.METAAPI.idFromName(providerObjectName(this.env,source))).fetch(providerUrl('/status',source));
   if(!provider.ok||!(await provider.json<{enabled:boolean}>()).enabled)return new Response('Source stopped',{status:409});
   const names=new Set(this.active().map(t=>t.nativeSymbol)),until=Date.now()+300000,phases:Record<string,string>={};
   this.state.backgroundPlanned=new Set(watches.map(w=>w.symbol)).size;
   for(const {symbol,row} of watches){
    const raw=row?.raw as MetaApiSpecification|undefined;
    if(!row||row.source!==source||!raw||raw.symbol!==row.symbol||comparisonIdentity(raw,source)?.id!==symbol)continue;
    if(this.rpc&&!names.has(row.symbol)&&names.size>=50){phases[symbol]='error';this.rememberFailure(new RpcFailure('TOO_MANY_SYMBOLS_IN_MARKET_WATCH',null,429));continue;}
    names.add(row.symbol);
    // Quote normalization only needs the price identity and trading specification below.
    const {symbol:nativeSymbol,digits,baseCurrency,profitCurrency,path,tradeMode,contractSize,description}=raw;
    const spec={symbol:nativeSymbol,digits,baseCurrency,profitCurrency,path,tradeMode,contractSize,description};
    let t=this.targets.get(symbol);
    if(!t||t.nativeSymbol!==nativeSymbol){
     if(t){this.deliveries.delete(t);this.publisher.close(symbol);}
     t={symbol,nativeSymbol,comparison:true,permanent:false,until,spec};this.targets.set(symbol,t);
    }
    t.spec=spec;t.until=until;phases[symbol]=t.error?'error':'subscribed';
   }
   this.state.enabled=true;await this.store();
   if(this.rpc&&this.ready&&[...names].some(n=>!this.subscribed.has(n)))this.disconnect();
   if(this.ready&&!this.rpc){for(const n of names)this.subscribe(n);}else this.ctx.waitUntil(this.connectStream());
   if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1000);
   return Response.json(phases);
  }
  if(url.pathname!=='/watch'||request.method!=='POST')return new Response('Not found',{status:404});
  const {symbol,nativeSymbol,comparison=false,permanent=false}=await request.json() as {symbol:string;nativeSymbol:string;comparison?:boolean;permanent?:boolean};
  if(typeof symbol!=='string'||symbol.length>128||typeof nativeSymbol!=='string'||nativeSymbol.length>128)return new Response('Invalid symbol',{status:400});
  const provider=await(await this.env.METAAPI.get(this.env.METAAPI.idFromName(providerObjectName(this.env,source))).fetch(providerUrl('/status',source))).json() as {enabled:boolean;configured:boolean};
  if(!provider.enabled||!provider.configured)return Response.json({phase:'stopped',message:'实时订阅未启动',streaming:true});
  let t=this.targets.get(symbol);
  if(t&&t.nativeSymbol!==nativeSymbol)return new Response('Native instrument changed',{status:409});
  if(!t){
   if(this.rpc){const names=new Set(this.active().map(t=>t.nativeSymbol));if(!names.has(nativeSymbol)&&names.size>=50)return Response.json({phase:'error',message:'MetaRPC 单终端最多同时订阅 50 个品种'},{status:429});}
   const r=await this.env.CONTRACTS.get(this.env.CONTRACTS.idFromName('all')).fetch('https://contracts/lookup?'+new URLSearchParams({source,symbol:nativeSymbol}));
   if(!r.ok)return Response.json({phase:'unavailable',message:'等待真实合约规格同步',streaming:true});
   const {raw:spec}=await r.json() as {raw:MetaApiSpecification};
   if(comparison?comparisonIdentity(spec,source)?.id!==symbol:exnessInstrumentCatalog([spec],source)[0].id!==symbol&&symbol!==nativeSymbol)return new Response('Invalid instrument mapping',{status:409});
   t={symbol,nativeSymbol,comparison,permanent,until:0,spec};this.targets.set(symbol,t);
  }
  t.until=Math.max(t.until,Date.now()+90000);t.permanent||=permanent;
  this.state.enabled=true;await this.store();
  if(this.rpc&&this.ready&&!this.subscribed.has(nativeSymbol))this.disconnect();
  if(this.ready&&!this.rpc)this.subscribe(nativeSymbol);
  else this.ctx.waitUntil(this.connectStream());
  if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+1000);
  return Response.json({...this.publicState(),symbol,nativeSymbol,phase:t.error?'error':this.ready?'live':'connecting',message:t.error??'已订阅源端实时推送'});
 }
 private disconnect(){try{this.stateWs?.close();}catch{}this.stateWs=undefined;this.stateSample=undefined;this.generation++;this.ready=false;const socket=this.ws;this.ws=undefined;try{socket?.close(1000,'Reconnect');}catch{}this.pending.clear();this.subscribed.clear();this.synchronizedHosts.clear();}
 private failover(){this.state.instanceIndex=this.instance===1?0:1;this.disconnect();}
 private request(body:Record<string,unknown>){
  if(!this.ws||this.ws.readyState!==1)return;
  const requestId=crypto.randomUUID().replaceAll('-','');
  this.pending.set(requestId,{type:String(body.type),native:typeof body.symbol==='string'?body.symbol:undefined,at:Date.now()});
  this.ws.send(streamRequest({...body,requestId},this.settings.METAAPI_ACCOUNT_ID!,this.session,++this.index,this.instance));
 }
 private subscribe(native:string){
  if(!this.ready||this.subscribed.has(native)||[...this.pending.values()].some(p=>p.native===native&&p.type==='subscribeToMarketData'))return;
  this.request({type:'subscribeToMarketData',symbol:native,subscriptions:[{type:'quotes',intervalInMilliseconds:0},{type:'ticks',intervalInMilliseconds:0}]});
 }
 private async connectStream(){
  if(this.opening)return this.opening;
  // Lease renewals must not tear down an open socket awaiting authentication.
  if(this.ws?.readyState===1)return;
  if(!this.state.enabled||!this.active().length)return;
  if(this.rpc&&Date.now()<(this.state.rpcError?.retryAt??0))return;
  this.opening=this.open();try{await this.opening;}finally{this.opening=undefined;}
 }
 private async open(){
  this.disconnect();const generation=this.generation;
  this.state.phase='connecting';this.state.message='正在连接 MetaApi 实时行情';
  try{
   if(this.rpc){
    const client=new MetaRpcClient(this.env,this.source),info=await client.accountInformation();
    this.rpcOffset=Number(info.utcTimezoneServerTimeShiftMinutes);
    if(!Number.isFinite(this.rpcOffset))throw Error('Missing broker clock offset');
    const names=[...new Set(this.active().map(t=>t.nativeSymbol))];
    const socket=await client.socket(names);socket.accept();
    if(generation!==this.generation||!this.state.enabled){socket.close();return;}
    this.ws=socket;this.subscribed=new Set(names);this.ready=true;
    Object.assign(this.state,{phase:'connected',identityVerified:true,brokerConnected:true,message:'MetaRPC 实时推送已连接',connectedAt:Date.now(),lastPacketAt:Date.now(),reconnects:this.state.reconnects+1});
    socket.addEventListener('message',event=>{
     if(generation!==this.generation)return;
     this.state.lastPacketAt=Date.now();
     try{
      const packet=JSON.parse(typeof event.data==='string'?event.data:new TextDecoder().decode(event.data));
      if(packet?.error){const failure=rpcFailure(packet,502);this.rememberFailure(failure);this.state.message=failure.message;this.disconnect();this.ctx.waitUntil(this.store());return;}
      const tick=packet?.data?.symbolTick;
      if(!tick||!this.subscribed.has(tick.symbol))return;
      const time=Number(tick.timeMsc)-this.rpcOffset*60000;
      this.acceptPrices([{...tick,brokerTime:tick.time,time:new Date(time).toISOString()}],[],this.state.lastPacketAt);
     }catch{this.state.message='MetaRPC 行情消息格式无效';}
    });
    const closed=()=>{if(generation===this.generation){this.disconnect();this.state.phase='connecting';this.state.message='等待 MetaRPC 推送重连';this.ctx.waitUntil(this.store().then(()=>this.ctx.storage.setAlarm(Date.now()+1500)));}};
    socket.addEventListener('close',closed);socket.addEventListener('error',closed);await this.store();return;
   }
   const settings=this.settings;
   const client=new MetaApiClient(settings.METAAPI_TOKEN!,settings.METAAPI_ACCOUNT_ID!,settings.METAAPI_REGION!,settings.METAAPI_DOMAIN!);
   const account=await client.account();
   if(String(account.login)!==settings.METAAPI_EXPECTED_LOGIN||account.server!==settings.METAAPI_EXPECTED_SERVER)throw new Error('MetaApi 实时账户身份不匹配');
   this.state.upstreamIntervalMs=typeof account.quoteStreamingIntervalInSeconds==='number'?account.quoteStreamingIntervalInSeconds*1000:undefined;
   const identity=await client.accountInformation();
   if(String(identity.login)!==settings.METAAPI_EXPECTED_LOGIN||identity.server!==settings.METAAPI_EXPECTED_SERVER)throw new Error('MetaApi 实时账户身份不匹配');
   if(generation!==this.generation||!this.state.enabled)return;
   this.state.identityVerified=true;this.session=crypto.randomUUID().replaceAll('-','');this.index=-1;this.lastEnvelope=-1;
   // Abort only the handshake. A permanent timeout signal also kills the
   // successfully upgraded WebSocket after 15 seconds in Workers.
   const handshake=new AbortController(),timer=setTimeout(()=>handshake.abort(),15000);
   let response:Response;
   try{response=await fetch(streamUrl(settings.METAAPI_REGION!,settings.METAAPI_DOMAIN!,settings.METAAPI_TOKEN!,this.instance),{headers:{Upgrade:'websocket'},signal:handshake.signal});}
   finally{clearTimeout(timer);}
   const socket=response.webSocket;
   if(!socket)throw new Error('MetaApi 实时连接未升级');
   if(generation!==this.generation||!this.state.enabled){socket.accept();socket.close();return;}
   this.ws=socket;socket.accept();this.state.connectedAt=Date.now();this.state.lastPacketAt=Date.now();this.state.reconnects++;
   socket.addEventListener('message',event=>{
    const received=Date.now();if(generation!==this.generation)return;
    const frame=typeof event.data==='string'?event.data:new TextDecoder().decode(event.data);
    this.serial=this.serial.then(()=>this.handle(frame,received,generation)).catch(()=>{this.state.message='实时消息处理失败，等待自动重连';});
    this.ctx.waitUntil(this.serial);
   });
   const closed=()=>{if(generation!==this.generation)return;this.failover();this.state.phase='connecting';this.state.message='实时连接中断，正在切换备用连接';this.ctx.waitUntil(this.store().then(()=>this.ctx.storage.setAlarm(Date.now()+1000)));};
   socket.addEventListener('close',closed);socket.addEventListener('error',closed);
  }catch(error){if(error instanceof RpcFailure)this.rememberFailure(error);this.failover();this.state.phase='error';this.state.message=error instanceof RpcFailure?error.message:error instanceof Error&&error.message.includes('身份')?error.message:(this.rpc?'MetaRPC':'MetaApi')+' 实时连接暂时不可用，自动重试';}
  await this.store();
 }
 private async handle(frame:string,received:number,generation:number){
  if(generation!==this.generation||!this.state.enabled||!activeMetaApiSource(this.env,this.source))return;
  this.state.lastPacketAt=received;
  if(frame.startsWith('0')){const hello=JSON.parse(frame.slice(1));this.pingInterval=Math.min(30000,Math.max(1000,Number(hello.pingInterval)||30000));this.lastPing=Date.now();return;}
  if(frame==='40'){this.request({type:'subscribe'});return;}
  if(frame==='2'){this.ws?.send('3');return;}
  if(frame==='41'||frame==='1'){this.failover();this.state.phase='connecting';this.state.message='实时连接中断，正在重连';return;}
  const packet=decodeStreamEvent(frame);if(!packet)return;
  if(packet.index!==undefined){if(packet.index<=this.lastEnvelope)return;this.lastEnvelope=packet.index;}
  const {event,data}=packet;
  if(data.accountId&&data.accountId!==this.settings.METAAPI_ACCOUNT_ID)return;
  if(data.instanceIndex!==undefined&&data.instanceIndex!==this.instance)return;
  if(event==='response'||event==='processingError'){
   const pending=this.pending.get(data.requestId);this.pending.delete(data.requestId);
   if(!pending)return;
   if(event==='processingError'){
    const message=`实时订阅暂时不可用（${String(data.error??'UpstreamError').replace(/[^A-Za-z]/g,'')}），自动重试`;
    if(pending.native){for(const t of this.targets.values())if(t.nativeSymbol===pending.native)t.error=message;}
    else if(!this.ready)this.state.message=message;
   }else if(pending.type==='subscribe'){this.authenticated();}
   else if(pending.type==='subscribeToMarketData'&&pending.native){this.subscribed.add(pending.native);for(const t of this.targets.values())if(t.nativeSymbol===pending.native)t.error=undefined;}
   return;
  }
  if(event!=='synchronization')return;
  if(data.accountId!==this.settings.METAAPI_ACCOUNT_ID)return;
  if(data.type==='authenticated'){if(data.sessionId&&data.sessionId!==this.session)return;this.authenticated();
   if(typeof data.host==='string'&&!this.synchronizedHosts.has(data.host)){
    this.synchronizedHosts.add(data.host);const since=new Date().toISOString();
    this.request({type:'synchronize',version:2,host:data.host,startingHistoryOrderTime:since,startingDealTime:since,specificationsHashes:[],positionsHashes:[],ordersHashes:[]});
   }
  }
  if(data.type==='disconnected'){this.state.brokerConnected=false;this.state.phase='connecting';this.state.message='券商实时连接中断，正在切换备用连接';this.failover();return;}
  if(data.type==='status'){this.state.brokerConnected=Boolean(data.connected);if(data.authenticated&&data.connected){if(!this.ready)this.authenticated();else {this.state.phase='connected';this.state.message='源端实时推送已连接';}}if(!data.connected){this.state.phase='connecting';this.state.message='等待券商实时连接';}}
  if(data.type==='downgradeSubscription'){
   this.state.downgraded=true;for(const t of this.targets.values())if(t.nativeSymbol===data.symbol)t.error='上游限制了实时订阅频率';return;
  }
  if(data.type!=='prices')return;
  // Matching account prices also prove the subscription is active; upstream
  // subscribe acknowledgements can time out while valid quotes keep arriving.
  if(!this.ready)this.authenticated();
  this.acceptPrices([...(data.prices??[]),...(data.ticks??[])],data.ticks??[],received);
 }
 private acceptPrices(prices:Record<string,any>[],ticks:Record<string,any>[],received:number){
  for(const t of this.active()){
   const batch:ReturnType<typeof parseTick>[]=[],seen=new Set<string>();
   for(const price of prices.filter(price=>price.symbol===t.nativeSymbol)){
    try{
     const nativeId=exnessInstrumentCatalog([t.spec],this.source)[0].id;
     const tick=normalizeMetaApiPrice(price,t.spec,nativeId,received,this.source);tick.symbol=t.symbol;
     if(t.lastEventId===tick.eventId||tick.time<(t.lastQuoteAt??0)||seen.has(tick.eventId!))continue;
     seen.add(tick.eventId!);
     tick.original={...tick.original,transport:this.rpc?'MetaRPC WebSocket':'MetaApi WebSocket',streamEvent:this.rpc||ticks.includes(price)?'ticks':'quotes'};
     if(received-tick.time>86400000){t.error='仅有历史报价，等待源端实时推送';continue;}
     const checked=parseTick({...tick,latencyMs:undefined},[this.source],[t.symbol],received);
     batch.push(checked);
    }catch{t.error='实时报价校验或存储失败，等待新推送';}
   }
   if(!batch.length)continue;
   batch.sort((a,b)=>a.time-b.time);
   const tick=batch.at(-1)!;t.lastQuoteAt=tick.time;t.lastReceivedAt=received;t.lastEventId=tick.eventId;
   let queue=this.deliveries.get(t);if(!queue){queue={ticks:[],running:false,retryAt:0};this.deliveries.set(t,queue);}
   queue.ticks.push(...batch);this.publish(t,queue);
  }
 }
 private publish(t:Target,queue:{ticks:ReturnType<typeof parseTick>[];running:boolean;retryAt:number}){
  if(queue.running||queue.retryAt>Date.now()||!this.state.enabled||!activeMetaApiSource(this.env,this.source))return;
  queue.running=true;
  this.ctx.waitUntil((async()=>{
   try{while(this.state.enabled&&activeMetaApiSource(this.env,this.source)&&queue.ticks.length){
    // Drain what has arrived while the preceding storage commit was in flight.
    // No polling timer or fixed batching delay is introduced.
    const batch=queue.ticks.splice(0,1000);
    try{
     await this.publisher.send(t.symbol,batch);
     const tick=batch.at(-1)!;t.error=undefined;this.state.lastQuoteAt=Math.max(this.state.lastQuoteAt??0,tick.time);this.state.lastReceivedAt=Math.max(this.state.lastReceivedAt??0,tick.received);this.state.quoteCount+=batch.length;
    }catch{queue.ticks.unshift(...batch);queue.retryAt=Date.now()+5000;t.error='实时报价存储失败，正在重试';break;}
   }}finally{queue.running=false;if(!queue.ticks.length)this.deliveries.delete(t);}
  })());
 }
 private authenticated(){this.ready=true;this.state.brokerConnected=true;this.state.phase='connected';this.state.message='源端实时推送已连接';for(const t of this.active())this.subscribe(t.nativeSymbol);}
 async alarm(){
  if(!activeMetaApiSource(this.env,this.source)){
   this.state.enabled=false;this.state.phase='stopped';this.state.message='来源已移除';
   this.disconnect();this.publisher.closeAll();this.deliveries.clear();await this.ctx.storage.deleteAlarm();await this.store();return;
  }
  if(!this.state.enabled)return;
  let reschedule=true;
  try{
   for(const [key,t] of this.targets)if(!t.permanent&&t.until<Date.now()){this.targets.delete(key);this.deliveries.delete(t);this.publisher.close(key);}
   for(const [t,queue] of this.deliveries)this.publish(t,queue);
   if(!this.active().length){reschedule=false;this.disconnect();this.publisher.closeAll();this.state.phase='idle';this.state.message='无活动行情订阅';return;}
   if(this.rpc){
    const active=new Set(this.active().map(t=>t.nativeSymbol));
    if(this.ready&&(active.size!==this.subscribed.size||[...active].some(s=>!this.subscribed.has(s))||Date.now()-(this.state.lastPacketAt??0)>90000||Date.now()-(this.state.connectedAt??0)>3600000))this.disconnect();
    if(!this.ready)await this.connectStream();
    if(this.ready)this.ctx.waitUntil(this.watchConnection());
    return;
   }
   if(this.ws?.readyState===1&&(Date.now()-(this.state.lastPacketAt??0)>60000||!this.ready&&Date.now()-(this.state.connectedAt??0)>60000||this.ready&&Date.now()-Math.max(this.state.lastReceivedAt??0,this.state.connectedAt??0)>30000))this.failover();
   if(!this.ws||this.ws.readyState!==1)await this.connectStream();
   if(this.ws?.readyState===1){
    if(Date.now()-this.lastPing>=this.pingInterval-1000){this.ws.send('2');this.lastPing=Date.now();}
    for(const [id,p] of this.pending)if(Date.now()-p.at>20000){this.pending.delete(id);if(p.native)for(const t of this.targets.values())if(t.nativeSymbol===p.native&&!t.lastReceivedAt)t.error='等待实时订阅响应，自动重试';}
    if(this.ready){
     const natives=[...new Set(this.active().map(t=>t.nativeSymbol))];
     for(const native of this.subscribed)if(!natives.includes(native)){this.request({type:'unsubscribeFromMarketData',symbol:native,subscriptions:[{type:'quotes'},{type:'ticks'}]});this.subscribed.delete(native);}
     for(const native of natives)this.subscribe(native);
     if(Date.now()-this.lastRefresh>30000){this.request({type:'refreshMarketDataSubscriptions',subscriptions:natives.map(symbol=>({symbol,subscriptions:[{type:'quotes',intervalInMilliseconds:0},{type:'ticks',intervalInMilliseconds:0}]}))});this.lastRefresh=Date.now();}
    }
   }
  }finally{await this.store();if(this.state.enabled&&reschedule)await this.ctx.storage.setAlarm(Date.now()+5000);}
 }
}
export class MetaApiLiveRoom extends MetaApiStreamRoom {}
