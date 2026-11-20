import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseTick,deviation,recordPriceChange,type Tick} from '../src/model.ts';
const now=Date.now(), valid={source:'mt5',symbol:'BTCUSDT',bid:100,ask:101,time:now,point:.01};
test('accepts normalized UTC quote, preserves receive time and absent transport measurement',()=>{assert.deepEqual(parseTick(valid,['mt5'],['BTCUSDT'],now),{...valid,received:now,latencyMs:null});});
test('rejects inverted, non-finite, unknown and incorrectly scaled timestamps',()=>{for(const patch of [{ask:99},{bid:NaN},{source:'other'},{time:Math.floor(now/1000)},{point:0},{time:now+120000},{latencyMs:-1}])assert.throws(()=>parseTick({...valid,...patch},['mt5'],['BTCUSDT'],now));});
test('bps uses the selected primary as denominator',()=>{assert.ok(Math.abs(deviation(100.1,100)-10)<1e-9);assert.ok(Math.abs(deviation(99.9,100)+10)<1e-9);});

test('observation clock distinguishes initial, repeated and moved prices and restarts after closure',()=>{
 const tick=(received:number,ask:number,previous?:Tick,marketStatus='OPEN')=>{
  const t:Tick={...valid,received,time:received-250,ask,latencyMs:null,original:{marketStatus}};
  recordPriceChange(t,previous);return t;
 };
 const first=tick(now,101),repeat=tick(now+2000,101,first),move=tick(now+5000,102,repeat);
 assert.equal(repeat.observedPriceSince,now);assert.equal(repeat.observedMove,false);
 assert.equal(move.observedPriceSince,now+5000);assert.equal(move.observedMove,true);
 assert.equal(tick(now+6000,102,move).observedMove,true);
 const closed=tick(now+7000,102,move,'CLOSED'),opened=tick(now+20000,102,closed);
 assert.equal(opened.observedPriceSince,now+20000);assert.equal(opened.observedMove,false);
});
