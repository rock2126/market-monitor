// Read-only initial catalog snapshot. No positions, account balances or history are saved.
import {readFile,writeFile} from 'node:fs/promises';
import WebSocket from 'ws';
import {MetaApiClient} from '../src/providers/metaapi-client.ts';
import {streamUrl,streamRequest,decodeStreamEvent} from '../src/providers/metaapi-stream-protocol.ts';
import {normalizeMetaApiContract} from '../src/providers/metaapi-model.ts';
const source=process.argv[2];
if(!['vantage','xm','lex','easymarkets'].includes(source))throw Error('Unsupported source');
const token=JSON.parse(await readFile('.private/metaapi.json','utf8')).token;
const c=JSON.parse(await readFile(`.private/metaapi-account-${source}.json`,'utf8'));
const client=new MetaApiClient(token,c.accountId,c.region,c.apiDomain);
const identity=await client.accountInformation();
if(String(identity.login)!==String(c.login)||identity.server!==c.server)throw Error('Terminal identity mismatch');
const symbols=await client.symbols(),expected=new Set(symbols);
async function capture(instance){
 const url=streamUrl(c.region,c.apiDomain,token,instance);url.protocol='wss:';
 const ws=new WebSocket(url),specs=new Map(),session=crypto.randomUUID().replaceAll('-','');let index=-1,syncId,started=false;
 const send=body=>ws.send(streamRequest(body,c.accountId,session,++index,instance));
 try{return await new Promise((resolve,reject)=>{
  const finish=(error)=>{clearTimeout(timer);error?reject(error):resolve([...specs.values()]);};
  const timer=setTimeout(()=>finish(Error('Catalog synchronization timed out')),90000);
  ws.on('error',()=>finish(Error('Catalog WebSocket failed')));
  ws.on('message',raw=>{try{
   const frame=String(raw);
   if(frame==='2'){ws.send('3');return;}
   if(frame==='40'){send({type:'subscribe'});return;}
   const packet=decodeStreamEvent(frame);if(!packet)return;
   const {event,data}=packet;
   if(data.accountId!==c.accountId||data.instanceIndex!==undefined&&data.instanceIndex!==instance)return;
   if(event==='processingError'){finish(Error('Catalog RPC rejected: '+String(data.error).replace(/[^A-Za-z]/g,'')));return;}
   if(event!=='synchronization')return;
   if(data.type==='authenticated'&&!started){
    started=true;syncId=crypto.randomUUID().replaceAll('-','');const since=new Date().toISOString();
    send({type:'synchronize',requestId:syncId,version:2,host:data.host,startingHistoryOrderTime:since,startingDealTime:since,specificationsHashes:[],positionsHashes:[],ordersHashes:[]});
   }
   if(data.type==='specifications'&&(!data.synchronizationId||data.synchronizationId===syncId)){
    for(const spec of data.specifications??[]){normalizeMetaApiContract(spec,source);if(expected.has(spec.symbol))specs.set(spec.symbol,spec);}
    for(const symbol of data.removedSymbols??[])specs.delete(symbol);
    if(specs.size===expected.size)finish();
   }
  }catch{finish(Error('Invalid catalog synchronization payload'));}});
 });}finally{ws.terminate();}
}
let specs;try{specs=await capture(1);}catch{specs=await capture(0);}
if(specs.length!==symbols.length)throw Error('Incomplete catalog');
await writeFile(`.private/metaapi-specifications-${source}.json`,JSON.stringify(specs),{mode:0o600});
console.log(JSON.stringify({source,identityVerified:true,count:specs.length,rawBytes:Buffer.byteLength(JSON.stringify(specs)),normalizedBytes:Buffer.byteLength(JSON.stringify(specs.map(s=>normalizeMetaApiContract(s,source))))}));
