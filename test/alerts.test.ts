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
test('only Lex deviation and stagnation alert, with fresh peers and exact thresholds',()=>{
 const now=100000,health=[{source:'lexapp',name:'App',enabled:true,targets:[{symbol:'XAUUSD'}]}];
 const app={source:'lexapp',symbol:'XAUUSD',bid:100,ask:100,time:now,received:now,changedAt:now-10001};
 const peer={...app,source:'honorpro',bid:99,ask:99};
 let rows=observations(health,now,[app,peer]);assert.equal(rows.length,2);assert.ok(rows.every(r=>r.bad===true&&r.delayMs===0));
 rows=observations(health,now,[{...app,changedAt:now-10000},{...peer,bid:100,ask:100}]);assert.ok(rows.every(r=>r.bad===false));
 assert.ok(observations(health,now,[app]).every(r=>r.bad===null));
 assert.ok(observations(health,now,[{...app,original:{marketStatus:'CLOSED'}},peer]).every(r=>r.bad===null));
 assert.equal(observations([{...health[0],enabled:false}],now,[app,peer]).length,0);
 assert.equal(observations([{source:'honorpro',name:'MT5',targets:[{symbol:'XAUUSD'}]}],now,[app,peer]).length,0);
 assert.ok(!rows.some(r=>/connection|catalog|heartbeat/.test(r.key)));
});

const reference={source:'vantage',symbol:'BTCUSD',bid:60000,ask:60000,time:100000,received:100000};
const lex={...reference,source:'lexapp'};
function deviation(own:typeof lex,peer=reference,extra={}){
 const health=[{source:'lexapp',name:'Lex App ws',targets:[{symbol:'BTCUSD'}]}];
 return observations(health,100000,[{...own,...extra},peer]).find(o=>o.key.includes('deviation:'))!;
}
test('strict decimal threshold is symmetric for BTC, FX and exponent-form quotes',()=>{
 for(const [price,expected] of [[59940,false],[60060,false],[59940.01,false],[60059.99,false],[59939.99,true],[60060.01,true]] as const){
  assert.equal(deviation({...lex,bid:price,ask:price}).bad,expected);
 }
 for(const factor of [1,1e-7]){
  assert.equal(deviation({...lex,bid:0.999*factor,ask:1.001*factor},{...reference,bid:0.999*factor,ask:1.001*factor}).bad,false);
 }
 assert.equal(deviation({...lex,bid:9.99e-8,ask:9.99e-8},{...reference,bid:1e-7,ask:1e-7}).bad,false);
});
test('both fresh source times must align, and stale or future quotes cannot confirm recovery',()=>{
 const open=deviation({...lex,bid:60061,ask:60063});
 const opened=transition(undefined,open,100000);
 assert.equal(opened.event?.evidence?.lex.mid,60062);
 assert.ok(opened.event!.evidence!.signedBps>10);
 const aligned=deviation({...lex,time:99000});
 assert.equal(aligned.evidence?.skewMs,1000);
 let state=transition(opened.incident,aligned,101000).incident;
 const badInputs=[deviation({...lex,time:98999}),deviation(lex,{...reference,received:89999}),deviation({...lex,time:102001}),
  deviation(lex,reference,{original:{marketStatus:'STALE'}})];
 for(const obs of badInputs){
  assert.equal(obs.bad,null);assert.equal(obs.evidence,undefined);
  state=transition(state,obs,106000,5000).incident;assert.equal(state.healthyAt,undefined);assert.equal(state.active,true);
 }
 const start=transition(state,aligned,107000,5000);
 assert.equal(start.event,undefined);
 const end=transition(start.incident,aligned,112000,5000);
 assert.equal(end.event?.kind,'recovery');assert.deepEqual(end.event?.evidence,aligned.evidence);
});
