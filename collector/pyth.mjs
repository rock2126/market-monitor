import {readFile} from 'node:fs/promises';
import {PythLazerClient} from '@pythnetwork/pyth-lazer-sdk';
import {normalizePyth} from './pyth-normalize.mjs';
const config=JSON.parse(await readFile(process.argv[2]??'collector/config.pyth.json','utf8'));
const key=process.env[config.apiKeyEnv??'PYTH_API_KEY'],token=process.env[config.tokenEnv??'INGEST_TOKEN'];
if(!key||!token)throw Error('PYTH_API_KEY and INGEST_TOKEN environment variables are required');
const client=await PythLazerClient.create({token:key,logger:console,webSocketPoolConfig:{numConnections:3,urls:config.urls??['wss://pyth-0.dourolabs.app/v1/prices/stream','wss://pyth-1.dourolabs.app/v1/prices/stream','wss://pyth-2.dourolabs.app/v1/prices/stream']}});
const queue=[];let sending=false;
async function drain(){
 if(sending||!queue.length)return;sending=true;
 try{while(queue.length){const batch=queue.slice(0,200);const r=await fetch(new URL('/api/ingest',config.workerUrl),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(batch),signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error(`Worker ingestion HTTP ${r.status}`);queue.splice(0,batch.length);}}
 catch(e){console.error(e.message);}
 finally{sending=false;}
}
client.addMessageListener(message=>{
 try{const value=message.value??message;if(value.type==='subscriptionError'||value.type==='error')throw Error(`Pyth subscription failed: ${JSON.stringify(value)}`);
 const ticks=normalizePyth(message,config.feeds);
 if(queue.length+ticks.length>5000){console.error('Pyth queue full; discarding oldest monitoring updates');queue.splice(0,queue.length+ticks.length-5000);}
 queue.push(...ticks);void drain();}catch(e){console.error(e.message);}
});
client.addAllConnectionsDownListener(()=>console.error('All Pyth connections down; SDK reconnecting'));
client.addConnectionRestoredListener(()=>console.info('Pyth connection restored'));
client.subscribe({type:'subscribe',subscriptionId:1,priceFeedIds:config.feeds.map(f=>f.priceFeedId),properties:['bestBidPrice','bestAskPrice','exponent','feedUpdateTimestamp'],formats:[],deliveryFormat:'json',channel:config.channel??'fixed_rate@200ms',parsed:true,ignoreInvalidFeeds:true});
const timer=setInterval(()=>void drain(),1000);
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{clearInterval(timer);client.shutdown();process.exit(0);});
