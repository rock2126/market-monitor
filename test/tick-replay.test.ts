import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {TickReplay} from '../src/tick-replay.ts';
import type {Tick} from '../src/model.ts';

test('captures both sides of alarm once, survives restart, paginates and expires',async()=>{
 const db=new DatabaseSync(':memory:');
 const sql={exec(query:string,...bindings:any[]){
  const rows=db.prepare(query).all(...bindings);
  return Object.assign(rows,{one:()=>rows[0],toArray:()=>rows});
 }};
 const at=Date.now()-1000,tick=(offset:number)=>({source:'honorpro',received:at+offset,time:at+offset-30,bid:10,ask:11} as Tick);
 const replay=new TickReplay(sql as any);
 replay.start('test',at,[tick(-31000),tick(-20)]);replay.start('test',at,[tick(-20)]);
 const restarted=new TickReplay(sql as any);
 restarted.append(Array.from({length:204},(_,i)=>tick(i+1)).concat(tick(30001)));
 const page=await restarted.page('test',0).json() as any;
 assert.equal(page.rows.length,200);assert.equal(page.rows[0].received,at-20);
 const last=await restarted.page('test',page.next).json() as any;
 assert.deepEqual(Object.assign({},last.sources[0]),{source:'honorpro',beforeTicks:1,afterTicks:204,lastBefore:at-20,firstAfter:at+1});
 assert.deepEqual(last.sources,page.sources);
 assert.equal(last.rows.length,5);assert.equal(last.next,null);assert.equal(last.rows.at(-1).received,at+204);
 db.exec('UPDATE replay_windows SET at=1');assert.equal(restarted.page('test',0).status,404);
 db.close();
});
