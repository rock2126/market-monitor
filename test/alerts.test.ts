import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transition,observations,type Observation} from '../src/alert-model.ts';
test('persistent incidents notify once, recover once and reset after uncertain market status',()=>{
 const o:Observation={key:'exness:connection',source:'exness',name:'Exness',condition:'Disconnected',bad:true,delayMs:120000};
 let result=transition(undefined,o,0);assert.equal(result.event,undefined);
 result=transition(result.incident,o,119999);assert.equal(result.event,undefined);
 result=transition(result.incident,o,120000);assert.equal(result.event?.kind,'alert');
 result=transition(result.incident,o,200000);assert.equal(result.event,undefined);
 result=transition(result.incident,{...o,bad:false},210000);assert.equal(result.event,undefined);
 result=transition(result.incident,{...o,bad:false},270000);assert.equal(result.event?.kind,'recovery');
 result=transition(result.incident,{...o,bad:false},500000);assert.equal(result.event,undefined);
 result=transition(result.incident,o,510000);result=transition(result.incident,{...o,bad:null},600000);result=transition(result.incident,o,700000);assert.equal(result.event,undefined,'Unobserved periods cannot count toward persistence');
});
test('quote anomalies require two fresh peers; idle, stopped, closed and common market closure are excluded',()=>{
 const now=1000000,base={enabled:true,activeSymbols:1,connected:true,lastPacketAt:now};
 const healthy=(source:string)=>({...base,source,name:source,targets:[{symbol:'XAUUSD',lastQuoteAt:now}]});
 const stale={...healthy('lexapp'),targets:[{symbol:'XAUUSD',lastQuoteAt:now,sourceStale:true}]};
 let rows=observations([stale,healthy('exness'),healthy('vantage')],now);assert.equal(rows.find(r=>r.key==='lexapp:quote:XAUUSD')?.bad,true);
 rows=observations([stale,healthy('exness')],now);assert.equal(rows.find(r=>r.key==='lexapp:quote:XAUUSD')?.bad,null);
 rows=observations([{...stale,enabled:false},healthy('exness'),healthy('vantage')],now);assert.equal(rows.find(r=>r.key==='lexapp:quote:XAUUSD')?.bad,null);assert.equal(rows.find(r=>r.key==='lexapp:connection')?.bad,null);
 rows=observations([{...stale,targets:[{symbol:'XAUUSD',lastQuoteAt:0,marketStatus:'CLOSED'}]},healthy('exness'),healthy('vantage')],now);assert.equal(rows.find(r=>r.key==='lexapp:quote:XAUUSD')?.bad,null);
 rows=observations([{...healthy('exness'),connected:false,activeSymbols:0}],now);assert.equal(rows.find(r=>r.key==='exness:connection')?.bad,null);
});
