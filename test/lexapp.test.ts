import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appContract,appTick,appSpecification,appInstrument} from '../src/providers/lexapp-model.ts';
import {buildComparisons} from '../src/providers/comparison-model.ts';
import {quoteState,compareQuotes} from '../public/quote-math.js';
import {specificationTables} from '../public/contract-spec.js';
const item={instrumentId:'fixture-gold',symbol:'XAUUSD',displayName:'Gold',assetClass:'COMMODITY',digits:3};
const detail={...item,baseCurrency:'XAU',quoteCurrency:'USD',point:'0.001',contractSize:'100',minLot:'0.01',maxLot:'10',volumeStep:'0.01',margin:{currency:'USD',calculationMode:'CFD_LEVERAGED',initial:'0',maintenance:'0',initialBuyRate:'2',initialSellRate:'2',maintenanceBuyRate:'1',maintenanceSellRate:'1'},swap:{mode:'POINTS',longRate:'-80.5',shortRate:'20.5',tripleDayOfWeek:3,dailyMultipliers:{SUNDAY:'0',MONDAY:'1',TUESDAY:'1',WEDNESDAY:'3',THURSDAY:'1',FRIDAY:'1',SATURDAY:'0'}},tradingTime:{timezone:'Etc/UTC',days:[{day:'MONDAY',closed:false,ranges:[{open:'00:00',close:'24:00'}]},{day:'SUNDAY',closed:true,ranges:[]}]}};
test('Lex App specifications keep app identity, decimal originals, UTC sessions and provided margin rates',()=>{
 const row=appContract(item,detail);
 assert.equal(row.source,'lexapp');assert.equal(row.contractSize,100);assert.equal(row.initialMargin,0);assert.equal(row.initialMarginBuyRate,2);
 assert.deepEqual(row.swapRates,[0,1,1,3,1,1,0]);assert.deepEqual(row.tradeSessions,{MONDAY:[{from:'00:00',to:'24:00'}],SUNDAY:[]});assert.equal(row.quoteSessions,null);
 assert.equal((row.raw as any).point,'0.001');assert.equal(row.sessionTimezone,'Etc/UTC');
 const html=specificationTables(row);assert.match(html,/Etc\/UTC/);assert.match(html,/市价买入<\/td><td>2/);
 const vantage={symbol:'XAUUSD',digits:3,baseCurrency:'XAU',profitCurrency:'USD',path:'Commodity\\Metals',contractSize:100};
 const groups=buildComparisons({vantage:[vantage],lexapp:[appSpecification(row)]});assert.equal(groups[0].id,'XAUUSD');assert.equal(groups[0].members.length,2);
 assert.throws(()=>appContract(item,{...detail,instrumentId:'another'}));
 assert.throws(()=>appContract(item,{...detail,point:'0.01'}));assert.throws(()=>appInstrument({...item,instrumentId:'../account'}));
});
test('Lex App source-stale quotes stay visible but never contribute to deviation, preserving source time',()=>{
 const row=appContract(item,detail),now=Date.now();
 const raw={type:'TICKER',instrumentId:item.instrumentId,bid:'4000.123',ask:'4000.456',point:'0.001000000',digits:3,sourceTimeMsc:now-10,publishedTimeMsc:now-5,stale:true,marketStatus:'STALE',priceBasis:'BID',flags:['BID']};
 const tick=appTick(raw,row,'XAUUSD',now);
 assert.equal(tick.time,raw.sourceTimeMsc);assert.equal(tick.received,now);assert.equal(tick.original?.bid,raw.bid);assert.equal(tick.source,'lexapp');
 assert.equal(quoteState(tick,now),'stale');assert.deepEqual(compareQuotes(tick,{...tick,original:{},source:'vantage'},now),{bid:null,mid:null});
 const live=appTick({...raw,stale:false,marketStatus:'OPEN'},row,'XAUUSD',now);assert.equal(quoteState(live,now),'live');assert.notEqual(live.eventId,tick.eventId);
 for(const bad of [{instrumentId:'wrong'},{digits:2},{point:'0.1'},{bid:'NaN'},{ask:'1'},{sourceTimeMsc:now+100000},{sourceTimeMsc:now-86400001}])assert.throws(()=>appTick({...raw,...bad},row,'XAUUSD',now));
});
