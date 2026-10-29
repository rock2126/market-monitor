import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatPrice,priceDigits,asOfTick} from '../public/quote-math.js';
test('preserves FX and fractional-point display precision',()=>{
 assert.equal(formatPrice(1.08347,.00001),'1.08347');
 assert.equal(formatPrice(80000.01,.01),'80000.01');
 assert.equal(priceDigits(.25),2);
 assert.equal(priceDigits(1e-8),8);
});
test('hover never reveals future quotes and handles gaps or unsorted input',()=>{
 const ticks=[{time:300,bid:3},{time:100,bid:1},{time:200,bid:2}];
 assert.equal(asOfTick(ticks,50),undefined);
 assert.equal(asOfTick(ticks,150)?.bid,1);
 assert.equal(asOfTick(ticks,200)?.bid,2);
 assert.equal(asOfTick(ticks,400)?.bid,3);
});
import {compareQuotes,quoteMetrics,quoteState} from '../public/quote-math.js';
test('stale primary suppresses deviations and clock-skew is explicit',()=>{
 const now=100000, primary={bid:100,ask:102,time:now,received:now},ref={bid:101,ask:103,time:now,received:now};
 assert.ok(Math.abs(compareQuotes(ref,primary,now).bid-100)<1e-8);
 assert.equal(compareQuotes(ref,{...primary,time:now-10001},now).bid,null);
 assert.equal(quoteState({...primary,time:now+3000},now),'clock-skew');
});
test('transport delay differs from API timing and stagnation survives unchanged ticks',()=>{
 assert.deepEqual(quoteMetrics({time:1000,received:1250,changedAt:500,latencyMs:9},2000),{latency:250,stagnation:1.5});
 assert.equal(quoteMetrics({time:2000,received:1000},2000).latency,null);
});
