import type {Env} from './env';
import type {Tick} from './model';

interface Channel {
 socket?:WebSocket;opening?:Promise<WebSocket>;closed:boolean;retryAt:number;
 failOpen?:(error:Error)=>void;
 pending?:{id:string;resolve:(reply:{ticks?:Tick[]})=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>};
}
// One ordered, acknowledged channel per active symbol. No batching timer or
// sampling: callers send as soon as a tick arrives and keep their retry queue.
export class QuotePublisher {
 private channels=new Map<string,Channel>();
 private quotes:Env['QUOTES'];
 constructor(quotes:Env['QUOTES']){this.quotes=quotes;}
 private drop(channel:Channel){
  const socket=channel.socket;channel.socket=undefined;channel.retryAt=Date.now()+30000;
  channel.failOpen?.(Error('Quote channel closed'));
  if(channel.pending){clearTimeout(channel.pending.timer);channel.pending.reject(Error('Quote acknowledgement missing'));channel.pending=undefined;}
  try{socket?.close(1000,'Quote channel closed');}catch{/* Already closed. */}
 }
 close(symbol:string){const c=this.channels.get(symbol);if(c){c.closed=true;this.drop(c);this.channels.delete(symbol);}}
 closeAll(){for(const symbol of this.channels.keys())this.close(symbol);}
 private async connect(symbol:string,channel:Channel,timeoutMs:number):Promise<WebSocket>{
  if(channel.socket?.readyState===1&&!channel.opening)return channel.socket;
  if(channel.opening)return channel.opening;
  channel.opening=(async()=>{
   // Abort only the handshake: a live timeout signal would tear down the
   // successfully upgraded WebSocket ten seconds later.
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
   let response:Response;
   try{response=await this.quotes.get(this.quotes.idFromName(symbol)).fetch('https://room/ingest-stream',{
    headers:{Upgrade:'websocket'},signal:controller.signal
   });}finally{clearTimeout(timer);}
   const socket=response.webSocket;
   if(!socket){await response.body?.cancel();throw Error('Quote channel unavailable');}
   socket.accept();
   if(channel.closed){socket.close();throw Error('Quote subscription closed');}
   channel.socket=socket;
   await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>this.drop(channel),timeoutMs);
    const finish=(error?:Error)=>{clearTimeout(timer);channel.failOpen=undefined;error?reject(error):resolve();};
    channel.failOpen=finish;
    socket.addEventListener('message',event=>{
     if(channel.socket!==socket)return;
     try{
      const packet=JSON.parse(String(event.data));
      if(channel.failOpen){
       if(packet.type==='ingest-ready'&&packet.protocol===1)finish();
       else this.drop(channel); // Old deployed quote objects use HTTP until updated.
       return;
      }
      const pending=channel.pending;
      if(!pending||packet.id!==pending.id)return;
      clearTimeout(pending.timer);channel.pending=undefined;
      if(packet.ok===true)pending.resolve(packet);else pending.reject(Error('Quote write rejected'));
     }catch{this.drop(channel);}
    });
    const closed=()=>{if(channel.socket===socket)this.drop(channel);};
    socket.addEventListener('close',closed);socket.addEventListener('error',closed);
   });
   return socket;
  })();
  try{return await channel.opening;}finally{channel.opening=undefined;}
 }
 retain(symbols:Set<string>){for(const symbol of this.channels.keys())if(!symbols.has(symbol))this.close(symbol);}
 async send(symbol:string,ticks:Tick[]):Promise<void>{await this.request(symbol,{ticks});}
 async latest(symbol:string,at:number):Promise<Tick[]>{
  const reply=await this.request(symbol,{readAt:at});
  if(!Array.isArray(reply.ticks))throw Error('Invalid quote snapshot');
  return reply.ticks;
 }
 private async request(symbol:string,body:{ticks:Tick[]}|{readAt:number}):Promise<{ticks?:Tick[]}>{
  // Preserve the former eight-second total read budget, including fallback,
  // so one failed channel cannot stretch an alert observation gap indefinitely.
  const deadline='readAt' in body?Date.now()+8000:undefined;
  const timeout=(maximum:number)=>Math.max(1,Math.min(maximum,deadline===undefined?maximum:deadline-Date.now()));
  let channel=this.channels.get(symbol);
  if(!channel){channel={closed:false,retryAt:0};this.channels.set(symbol,channel);}
  try{
   if(Date.now()<channel.retryAt)throw Error('Quote channel cooldown');
   const socket=await this.connect(symbol,channel,timeout(deadline===undefined?10000:2000));
   if(channel.pending)throw Error('Concurrent quote batches for one symbol');
   return await new Promise<{ticks?:Tick[]}>((resolve,reject)=>{
    const id=crypto.randomUUID(),timer=setTimeout(()=>this.drop(channel!),timeout(deadline===undefined?10000:2000));
    channel!.pending={id,resolve,reject,timer};
    try{socket.send(JSON.stringify({id,...body}));}catch{this.drop(channel!);}
   });
  }catch{
   if(channel.closed)throw Error('Quote subscription closed');
   // Traffic during cooldown must not push its expiry forward indefinitely.
   if(Date.now()>=channel.retryAt)this.drop(channel);
   // Also handles an acknowledgement lost after commit: receiver deduplication
   // makes this retry safe. HTTP compatibility permits rolling code updates.
   const write='ticks' in body;
   if(deadline!==undefined&&Date.now()>=deadline)throw Error('Quote read timed out');
   const response=await this.quotes.get(this.quotes.idFromName(symbol)).fetch(write?'https://room/':'https://room/latest?at='+body.readAt,write?{method:'POST',body:JSON.stringify(body.ticks)}:{signal:AbortSignal.timeout(timeout(8000))});
   if(!response.ok)throw Error('Quote request failed');
   return write?{}:await response.json<{ticks:Tick[]}>();
  }
 }
}
