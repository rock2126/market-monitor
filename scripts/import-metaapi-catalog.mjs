// Import a verified streaming snapshot in bounded, atomically published batches.
import {readFile,writeFile} from 'node:fs/promises';
const source=process.argv[2],base=new URL(process.argv[3]??'https://market-monitor.chenwei1996.com');
if(!['vantage','xm','lex','easymarkets'].includes(source))throw Error('Unsupported source');
const secrets=JSON.parse(await readFile('.private/cloudflare-secrets.json','utf8'));
const specifications=JSON.parse(await readFile(`.private/metaapi-specifications-${source}.json`,'utf8'));
async function api(body){
 const response=await fetch(new URL('/api/providers/metaapi/import?source='+source,base),{method:'POST',headers:{Authorization:'Bearer '+secrets.INGEST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
 if(!response.ok){await response.body?.cancel();throw Error('Catalog import HTTP '+response.status);}
 return response.json();
}
const job=await api({operation:'begin',total:specifications.length});
let offset=0;
while(offset<specifications.length){
 try{const result=await api({operation:'batch',id:job.id,offset,specifications:specifications.slice(offset,offset+250)});offset=result.completed;}
 catch(error){
  const status=await api({operation:'status',id:job.id});
  if(status.completed<=offset)throw error;offset=status.completed;
 }
 if(offset%1000===0||offset===specifications.length)console.log(JSON.stringify({source,completed:offset,total:specifications.length}));
}
const result=await api({operation:'complete',id:job.id});
if(result.accepted!==specifications.length)throw Error('Incomplete published snapshot');
await writeFile(`evidence/${source}-catalog-import.json`,JSON.stringify({source,checkedAt:new Date().toISOString(),native:specifications.length,published:result.accepted,atomic:true},null,2)+'\n');
console.log(JSON.stringify({source,published:result.accepted}));
