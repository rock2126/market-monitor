// One real quote request per account instrument, with bounded concurrency and no persistent subscription.
import {readFile,writeFile} from 'node:fs/promises';
import {MetaApiClient,MetaApiError} from '../src/providers/metaapi-client.ts';
const secrets=JSON.parse(await readFile(new URL('../.private/metaapi-secrets.json',import.meta.url),'utf8'));
const client=new MetaApiClient(secrets.METAAPI_TOKEN,secrets.METAAPI_ACCOUNT_ID,secrets.METAAPI_REGION,secrets.METAAPI_DOMAIN);
const capture=JSON.parse(await readFile(new URL('../evidence/exness-live-contracts.json',import.meta.url),'utf8'));
const native=await client.symbols(),bySymbol=new Map(capture.rows.map(row=>[row.symbol,row]));
const results=[];let next=0;
async function run(){
 while(next<native.length){
  const symbol=native[next++],row=bySymbol.get(symbol),checkedAt=Date.now();
  let result;
  try{
   const price=await client.price(symbol,false),time=typeof price.time==='string'?Date.parse(price.time):NaN;
   const valid=price.symbol===symbol&&typeof price.bid==='number'&&typeof price.ask==='number'&&price.bid>0&&price.ask>=price.bid&&Number.isFinite(time);
   result={symbol,category:row?.category,tradeMode:row?.raw?.tradeMode,checkedAt:new Date(checkedAt).toISOString(),status:valid?(Date.now()-time<=10000?'fresh':'stale'):'no-valid-quote',price};
  }catch(error){result={symbol,category:row?.category,tradeMode:row?.raw?.tradeMode,checkedAt:new Date(checkedAt).toISOString(),status:'upstream-error',httpStatus:error instanceof MetaApiError?error.status:null};}
  results.push(result);
  if(results.length%25===0||results.length===native.length)console.log(`Checked ${results.length}/${native.length} native instruments`);
 }
}
await Promise.all([run(),run()]);
results.sort((a,b)=>a.symbol.localeCompare(b.symbol));
const counts={};for(const r of results)counts[r.status]=(counts[r.status]??0)+1;
const report={checkedAt:new Date().toISOString(),realSample:true,nativeCount:native.length,checked:results.length,counts,results};
await writeFile(new URL('../evidence/exness-universe-quote-audit.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({nativeCount:native.length,checked:results.length,counts}));
