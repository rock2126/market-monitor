import {test} from 'node:test';
import assert from 'node:assert/strict';
import {streamUrl,streamRequest,decodeStreamEvent} from '../src/providers/metaapi-stream-protocol.ts';
test('MetaApi streaming decodes sticky JSON payload and only permits read-only requests',()=>{
 const packet={accountId:'fixture',type:'prices',prices:[{symbol:'EURUSDm',bid:1.1,ask:1.2}]};
 assert.deepEqual(decodeStreamEvent('42'+JSON.stringify(['synchronization',{index:12,data:[JSON.stringify(packet)]}])),{event:'synchronization',index:12,data:packet});
 assert.equal(decodeStreamEvent('3'),null);
 assert.throws(()=>streamRequest({type:'trade'},'fixture','session',0),/Unsupported/);
 const [,envelope]=JSON.parse(streamRequest({type:'subscribe'},'fixture','session',0).slice(2));
 assert.equal(envelope.data[0].sessionId,'session');assert.equal(envelope.data[0].accountId,'fixture');
 const url=streamUrl('london','agiliumtrade.ai','private-token');
 assert.equal(url.hostname,'mt-client-api-v1.london-a.agiliumtrade.ai');assert.equal(url.searchParams.get('EIO'),'3');
 assert.throws(()=>streamUrl('london','attacker.example','private-token'),/Invalid/);
});
