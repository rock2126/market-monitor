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
