import {test} from 'node:test';
import assert from 'node:assert/strict';
import {enrichContract,specificationAttributes,specificationFields} from '../src/contract-attributes.ts';
import {formatAttribute,sessionDay,swapRate,specificationTables} from '../public/contract-spec.js';
test('old stored contracts expose all new specification fields without losing zero or weekdays',()=>{
 const raw={priceCalculationMode:'SYMBOL_CALC_MODE_FOREX',swapMode:'SYMBOL_SWAP_MODE_POINTS',swapRates:[0,1,1,3,1,1,0],swapRollover3Days:'WEDNESDAY',initialMargin:0,maintenanceMargin:0,quoteSessions:{MONDAY:[{from:'01:05:00.000',to:'23:54:59.999'}]},tradeSessions:{MONDAY:[]}};
 const row=enrichContract({symbol:'USDCAD.s',raw});
 for(const [field,native] of Object.entries(specificationFields))assert.deepEqual(row[field],raw[native]??null);
 assert.equal(formatAttribute(row,'calculationMode'),'外汇');assert.equal(formatAttribute(row,'swapCalculationType'),'点模式');
 assert.match(formatAttribute(row,'swapRates'),/星期三 3/);assert.match(formatAttribute(row,'swapRates'),/星期日 0/);
 assert.equal(formatAttribute(row,'swapRollover3Days'),'星期三');assert.equal(row.initialMargin,0);
 assert.equal(specificationAttributes({}).initialMargin,null);
 assert.equal(enrichContract({...row,initialMargin:20}).initialMargin,20);
});
test('weekly schedule preserves multiple sessions, closed days, missing data and exact boundaries',()=>{
 const sessions={MONDAY:[{from:'00:00:00.000',to:'12:00:00.000'},{from:'13:00:00.000',to:'23:59:59.999'}],SUNDAY:[]};
 assert.equal(sessionDay(sessions,0),'休市');assert.equal(sessionDay(sessions,2),'—');
 assert.equal(sessionDay(sessions,1),'00:00:00.000–12:00:00.000 / 13:00:00.000–23:59:59.999');
 assert.equal(swapRate([0,1],0),'0');assert.equal(swapRate([0,1],2),'—');
 const html=specificationTables({raw:{quoteSessions:sessions,swapRates:[0,1,1,3,1,1,0],initialMargin:0}});
 assert.ok(html.includes('市价买入')&&html.includes('市价卖出'));
 assert.ok(html.includes('维持保证金比例')&&html.includes('未提供'));
 assert.ok(!html.includes('[object Object]'));assert.match(html,/星期三<\/td><td>3/);
 const escaped=specificationTables({raw:{quoteSessions:{MONDAY:[{from:'<script>',to:'24:00:00'}]}}});
 assert.ok(!escaped.includes('<script>'));assert.ok(escaped.includes('&lt;script&gt;'));
});

test('MetaRPC weekday keys work for saved contracts, including zero and missing days',()=>{
 const rates={Sunday:0,Wednesday:3};
 assert.equal(swapRate(rates,0),'0');
 assert.equal(swapRate(rates,1),'—');
 assert.match(formatAttribute({swapRates:rates},'swapRates'),/星期三 3/);
});
