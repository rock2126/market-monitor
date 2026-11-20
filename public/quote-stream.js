// A snapshot acknowledges startup. A heartbeat confirms the transport during quiet markets.
export function monitorQuoteStream(channel, useEvents, onQuote, onRetry) {
 const started=Date.now();
 let lastPacket=started, lastPing=started, receivedQuote=false, stopped=false;
 const close=()=>{
  if(stopped)return;
  stopped=true;
  clearInterval(watchdog);
  channel.onmessage=channel.onerror=channel.onopen=null;
  if(!useEvents)channel.onclose=null;
  channel.close();
 };
 const retry=reason=>{
  if(stopped)return;
  close();
  onRetry(reason);
 };
 const watchdog=setInterval(()=>{
  const now=Date.now();
  if(!receivedQuote&&now-started>=(useEvents?15000:8000))return retry('等待首包超时');
  if(now-lastPacket>=30000)return retry('推送连接无响应');
  if(receivedQuote&&!useEvents&&channel.readyState===1&&now-lastPacket>=8000&&now-lastPing>=8000){
   lastPing=now;
   try{channel.send('monitor-ping');}catch{retry('心跳发送失败');}
  }
 },1000);
 channel.onmessage=event=>{
  if(stopped)return;
  let frame;
  try{frame=JSON.parse(event.data);}catch{return retry('行情帧解析失败');}
  if(frame?.type==='heartbeat'){lastPacket=Date.now();return;}
  if(!['snapshot','ticks'].includes(frame?.type)||!Array.isArray(frame.ticks)||!Number.isFinite(frame.serverTime))return retry('行情帧无效');
  receivedQuote=true;lastPacket=Date.now();
  onQuote(frame);
 };
 if(useEvents)channel.addEventListener('heartbeat',()=>{if(!stopped)lastPacket=Date.now();});
 else channel.onclose=()=>retry('行情连接已关闭');
 channel.onerror=()=>retry('行情连接失败');
 return close;
}
