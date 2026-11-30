import {test} from 'node:test';
import assert from 'node:assert/strict';
import {QuotePublisher} from '../src/quote-publisher.ts';
import type {Tick} from '../src/model.ts';

test('HTTP fallback traffic does not indefinitely postpone WebSocket recovery',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']});
 let upgrades=0,posts=0;
 class Socket {
  readyState=1;
  listeners=new Map<string,((event:any)=>void)[]>();
  emit(data:unknown){for(const fn of this.listeners.get('message')??[])fn({data:JSON.stringify(data)});}
  accept(){queueMicrotask(()=>this.emit({type:'ingest-ready',protocol:1}));}
  addEventListener(event:string,fn:(event:any)=>void){this.listeners.set(event,[...(this.listeners.get(event)??[]),fn]);}
  send(data:string){const {id}=JSON.parse(data);queueMicrotask(()=>this.emit({id,ok:true}));}
  close(){this.readyState=3;}
 }
 const namespace={idFromName:(s:string)=>s,get:()=>({fetch:async(url:string)=>{
  if(url.endsWith('/ingest-stream')){upgrades++;return upgrades===1?new Response(null,{status:503}):{webSocket:new Socket()};}
  posts++;return Response.json({accepted:true});
 }})};
 const publisher=new QuotePublisher(namespace as any),ticks=[{} as Tick];
 await publisher.send('test',ticks);
 for(let i=0;i<5;i++){t.mock.timers.tick(5000);await publisher.send('test',ticks);}
 assert.equal(upgrades,1);assert.equal(posts,6);
 t.mock.timers.tick(5001);await publisher.send('test',ticks);
 assert.equal(upgrades,2);assert.equal(posts,6);
 publisher.closeAll();
});
