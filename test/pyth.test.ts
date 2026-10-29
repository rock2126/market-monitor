import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizePyth} from '../collector/pyth-normalize.mjs';
test('Lazer uses actual bid/ask mantissas and per-feed freshness, not envelope time or confidence bands',()=>{
 const config=[{priceFeedId:1,symbol:'BTCUSD',nativeSymbol:'BTC/USD',nativeQuote:'USD',canonicalQuote:'USD',point:.01}];
 const message={type:'json',value:{type:'streamUpdated',parsed:{timestampUs:'1758690761750000',priceFeeds:[{priceFeedId:1,bestBidPrice:'11222498842767',bestAskPrice:'11224513591935',exponent:-8,feedUpdateTimestamp:'1758690761700000'}]}}};
 const [tick]=normalizePyth(message,config);assert.equal(tick.time,1758690761700);assert.equal(tick.bid,112224.98842767);assert.equal(tick.ask,112245.13591935);
 message.value.parsed.priceFeeds[0].bestBidPrice=null;assert.deepEqual(normalizePyth(message,config),[]);
});
