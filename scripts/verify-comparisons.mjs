// Read real published prices only; never submits synthetic market data.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
const base=process.argv[2]??'https://market-monitor.chenwei1996.com';
async function get(path,body){
 const response=await fetch(new URL(path,base),{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)});
 assert.ok(response.ok,`HTTP ${response.status}`);return response.json();
}
const config=await get('/api/config');
const output=new URL('../evidence/all-comparisons-live-verification.json',import.meta.url);
const retry=process.argv.includes('--retry-pending');
const report=retry?JSON.parse(await readFile(output,'utf8')):{url:base,startedAt:new Date().toISOString(),realSamples:true,nativeCount:config.instruments.length,comparisonCount:config.comparisons.length,groups:[]};
assert.equal(report.url,base);
// Keep current contract metadata even when retrying only unavailable upstreams.
for(const entry of report.groups)for(const member of entry.members){const current=config.comparisons.find(g=>g.id===entry.id)?.members.find(m=>m.source===member.source);if(current)member.contractSize=current.contractSize;}
async function save(){report.checkedAt=new Date().toISOString();await writeFile(output,JSON.stringify(report,null,2)+'\n');}
const queue=config.comparisons.filter(g=>!retry||!report.groups.find(old=>old.id===g.id)?.twoSourcesVerified);
async function verify(group){
 const entry={code:group.code,id:group.id,quoteCurrency:group.quoteCurrency,members:[],mismatches:0};
 try{
  assert.equal(new Set(group.members.map(m=>m.source)).size,group.members.length);
  await get('/api/watch',{symbol:group.id});
  const deadline=Date.now()+45000;let snapshot,status;
  do{
   snapshot=await get('/api/snapshot?symbol='+encodeURIComponent(group.id));
   if(group.members.every(m=>snapshot.ticks.some(t=>t.source===m.source)))break;
   status=await get('/api/quote-status?symbol='+encodeURIComponent(group.id));
   if(status.members?.every(m=>['stale','stopped','unavailable'].includes(m.phase)))break;
   await new Promise(r=>setTimeout(r,1500));
  }while(Date.now()<deadline);
  status=await get('/api/quote-status?symbol='+encodeURIComponent(group.id));
  for(const member of group.members){
   const ticks=snapshot.ticks.filter(t=>t.source===member.source),tick=ticks.at(-1);
   const item={source:member.source,nativeSymbol:member.nativeSymbol,contractSize:member.contractSize,phase:status.members?.find(m=>m.source===member.source)?.phase??'unknown',samples:ticks.length};
   if(tick){
    for(const t of ticks){
     assert.equal(t.symbol,group.id);assert.equal(t.original.nativeSymbol,member.nativeSymbol);
     assert.equal(t.bid,t.original.bid);assert.equal(t.ask,t.original.ask);assert.equal(t.time,t.original.time);
     assert.equal(t.original.nativeQuote,group.quoteCurrency);assert.equal(t.original.canonicalQuote,group.quoteCurrency);
     assert.equal(t.point,member.point);assert.ok(t.bid>0&&t.ask>=t.bid);
    }
    Object.assign(item,{bid:tick.bid,ask:tick.ask,time:tick.time,ageMs:Date.now()-tick.time,fresh:Date.now()-tick.time<=10000});
   }else item.message=status.members?.find(m=>m.source===member.source)?.message??'未收到报价';
   entry.members.push(item);
  }
  entry.twoSourcesVerified=entry.members.every(m=>m.samples>0);
 }catch(error){entry.error=error.message;entry.mismatches=error.name==='AssertionError'?1:0;}
 report.groups=report.groups.filter(g=>g.id!==entry.id);report.groups.push(entry);await save();
 console.log(JSON.stringify({code:entry.code,twoSourcesVerified:entry.twoSourcesVerified,members:entry.members.map(m=>({source:m.source,phase:m.phase,fresh:m.fresh,samples:m.samples,message:m.message})),error:entry.error}));
}
await Promise.all(Array.from({length:3},async()=>{while(queue.length)await verify(queue.shift());}));
report.groups.sort((a,b)=>a.code.localeCompare(b.code));
report.twoSourceGroups=report.groups.filter(g=>g.twoSourcesVerified).length;
report.freshGroups=report.groups.filter(g=>g.members.length===2&&g.members.every(m=>m.fresh)).length;
report.mismatches=report.groups.reduce((n,g)=>n+g.mismatches,0);
report.pending=report.groups.filter(g=>!g.twoSourcesVerified).map(g=>g.code);
await save();console.log(JSON.stringify({comparisonCount:report.comparisonCount,twoSourceGroups:report.twoSourceGroups,freshGroups:report.freshGroups,mismatches:report.mismatches,pending:report.pending}));
if(report.mismatches||report.groups.some(g=>g.error)||report.pending.length)process.exitCode=1;
