export function normalizePyth(message, feeds) {
 const value=message.value??message;
 if(message.type==='json'&&value.type!=='streamUpdated')return [];
 const parsed=value.parsed;if(!parsed)return [];
 const result=[];
 for(const feed of parsed.priceFeeds){
  const config=feeds.find(f=>f.priceFeedId===feed.priceFeedId);if(!config)continue;
  if(feed.bestBidPrice==null||feed.bestAskPrice==null||feed.feedUpdateTimestamp==null||feed.exponent==null)continue;
  if(config.nativeQuote!==config.canonicalQuote)throw Error('Pyth requires a matching quote currency; route cross-currency feeds through an explicit FX converter');
  const factor=10**Number(feed.exponent)*(config.priceMultiplier??1),bid=Number(feed.bestBidPrice)*factor,ask=Number(feed.bestAskPrice)*factor;
  const time=Number(BigInt(feed.feedUpdateTimestamp)/1000n);
  if(!Number.isFinite(bid)||!Number.isFinite(ask)||bid<=0||ask<bid)throw Error('Invalid Pyth bid/ask');
  result.push({source:'pyth',symbol:config.symbol,bid,ask,point:config.point,time,eventId:`${feed.priceFeedId}:${feed.feedUpdateTimestamp}:${feed.bestBidPrice}:${feed.bestAskPrice}`,original:{nativeSymbol:config.nativeSymbol,nativeQuote:config.nativeQuote,canonicalQuote:config.canonicalQuote,priceMultiplier:config.priceMultiplier??1,bidMantissa:String(feed.bestBidPrice),askMantissa:String(feed.bestAskPrice),exponent:Number(feed.exponent),feedUpdateTimestamp:String(feed.feedUpdateTimestamp),envelopeTimestampUs:String(parsed.timestampUs)}});
 }
 return result;
}
