import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseTick,deviation} from '../src/model.ts';
const now=Date.now(), valid={source:'mt5',symbol:'BTCUSDT',bid:100,ask:101,time:now,point:.01};
test('accepts normalized UTC quote, preserves receive time and absent transport measurement',()=>{assert.deepEqual(parseTick(valid,['mt5'],['BTCUSDT'],now),{...valid,received:now,latencyMs:null});});
test('rejects inverted, non-finite, unknown and incorrectly scaled timestamps',()=>{for(const patch of [{ask:99},{bid:NaN},{source:'other'},{time:Math.floor(now/1000)},{point:0},{time:now+120000},{latencyMs:-1}])assert.throws(()=>parseTick({...valid,...patch},['mt5'],['BTCUSDT'],now));});
test('bps uses the selected primary as denominator',()=>{assert.ok(Math.abs(deviation(100.1,100)-10)<1e-9);assert.ok(Math.abs(deviation(99.9,100)+10)<1e-9);});
