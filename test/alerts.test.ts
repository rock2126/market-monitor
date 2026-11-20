import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alertEvidenceLines,transition,observations,type Observation} from '../src/alert-model.ts';
test('persistent incidents notify once, recover once and reset after uncertain market status',()=>{
 const o:Observation={key:'example',source:'lexapp',name:'Lex',condition:'test',bad:true,delayMs:30000};
 let result=transition(undefined,o,0);
 const step=(bad:boolean|null,at:number)=>{result=transition(result.incident,{...o,bad},at);return result.event?.kind;};
 for(let t=5000;t<30000;t+=5000)assert.equal(step(true,t),undefined);
 assert.equal(step(true,30000),'alert');
 assert.equal(step(true,35000),undefined);
 for(let t=40000;t<120000;t+=5000)assert.equal(step(false,t),undefined);
 assert.equal(step(true,120000),undefined);
 assert.equal(step(false,125000),undefined);
 assert.equal(step(null,130000),undefined);
 assert.equal(step(false,135000),undefined);
 for(let t=170000;t<290000;t+=5000)assert.equal(step(false,t),undefined);
 assert.equal(step(false,290000),'recovery');
 assert.equal(result.event?.healthySince,170000);assert.equal(result.event?.since,0);
 assert.equal(step(false,295000),undefined);
 assert.equal(step(true,300000),undefined);
 assert.equal(step(true,340000),undefined,'a long gap resets confirmation');

});
test('only Lex deviation and stagnation alert, with fresh peers and exact thresholds',()=>{
 const now=100000,health=[{source:'lexapp',name:'App',enabled:true,targets:[{symbol:'XAUUSD'}]}];
 const app={source:'lexapp',symbol:'XAUUSD',bid:100,ask:100,time:now,received:now,observedPriceSince:now-10001,observedMove:true};
 const peer={...app,source:'honorpro',observedPriceSince:now-500,bid:99,ask:99};
 let rows=observations(health,now,[app,peer]);assert.equal(rows.length,2);assert.ok(rows.every(r=>r.bad===true&&r.delayMs===30000));
 const stagnant=rows[0];
 assert.equal(transition(undefined,{...stagnant,delayMs:0},now).event?.since,now-10001);
 for(const other of [{...peer,observedMove:false},{...peer,observedPriceSince:now-10001},{...peer,original:{stale:true}}]){
  assert.equal(observations(health,now,[app,other])[0].bad,null);
 }
 assert.equal(observations(health,now,[{...app,received:now-11000,time:now-11000,observedPriceSince:now-12000},peer])[0].bad,true);
 assert.equal(observations(health,now,[{...app,original:{stale:true}},peer])[0].bad,null);
 rows=observations(health,now,[{...app,observedPriceSince:now-10000},{...peer,bid:100,ask:100}]);assert.ok(rows.every(r=>r.bad===false));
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
 const opened=transition(undefined,{...open,delayMs:0},100000);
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

test('stagnation evidence retains HonorPro alongside the triggering peer, including absent or unchanged ticks',()=>{
 const now=100000,health=[{source:'lexapp',name:'Lex',targets:[{symbol:'XPDUSD'}]}];
 const common={symbol:'XPDUSD',time:now,received:now,bid:11,ask:12,observedMove:true,recentTicks:3};
 const app={...common,source:'lexapp',observedPriceSince:now-44900};
 const peer={...common,source:'vantage',observedPriceSince:now-1800};
 const honor={...common,source:'honorpro',observedPriceSince:now-22000,received:now-1000};
 const lines=(more:typeof honor[])=>{
  const o=observations(health,now,[app,peer,...more])[0];
  const e=transition(undefined,{...o,delayMs:0},now).event!;
  return alertEvidenceLines(e)!.join('\n');
 };
 assert.match(lines([honor]),/HonorPro · 最近变价距检测 22.0 秒 · 最近 Tick 距检测 1.0 秒 · 前 30 秒 3 条 Tick/);
 assert.match(lines([honor]),/Vantage · 最近变价距检测 1.8 秒/);
 assert.match(lines([]),/HonorPro · 暂无 Tick 记录/);
 assert.match(lines([{...honor,observedMove:false}]),/HonorPro · 尚无已确认变价/);
});
