import {test} from 'node:test';
import assert from 'node:assert/strict';
import {monitorQuoteStream} from '../public/quote-stream.js';

for(const useEvents of [false,true]){
 test((useEvents?'SSE':'WebSocket')+' retries an indefinitely pending first frame',t=>{
  t.mock.timers.enable({apis:['Date','setInterval']});
  const reasons:string[]=[];
  const channel={close(){},addEventListener(){}};
  monitorQuoteStream(channel,useEvents,()=>assert.fail(),(reason:string)=>reasons.push(reason));
  t.mock.timers.tick(useEvents?15000:8000);
  t.mock.timers.tick(30000);
  assert.deepEqual(reasons,['等待首包超时']);
 });
}
test('heartbeats keep a quiet connection alive, silent disconnects retry once',t=>{
 t.mock.timers.enable({apis:['Date','setInterval']});
 let tickFrames=0,pings=0,failures=0;
 const channel={readyState:1,send(){pings++;},close(){},onmessage:null as any};
 const close=monitorQuoteStream(channel,false,()=>tickFrames++,()=>failures++);
 channel.onmessage({data:JSON.stringify({type:'snapshot',serverTime:1,ticks:[]})});
 for(let i=0;i<4;i++){
  t.mock.timers.tick(8000);
  channel.onmessage({data:'{"type":"heartbeat"}'});
 }
 assert.equal(pings,4);assert.equal(tickFrames,1);assert.equal(failures,0);
 t.mock.timers.tick(30000);assert.equal(failures,1);
 close();t.mock.timers.tick(30000);assert.equal(failures,1);
});
