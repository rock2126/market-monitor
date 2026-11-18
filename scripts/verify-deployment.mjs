// Read-only verification: never uploads synthetic quotes to production.
import assert from 'node:assert/strict';
const base=process.argv[2];if(!base)throw Error('Usage: node scripts/verify-deployment.mjs https://your-worker.workers.dev');
const evidence={url:base,checkedAt:new Date().toISOString(),checks:[]};
for(const path of ['/','/contracts','/app.js','/quote-math.js','/contracts.js','/provider-status.js','/instrument-picker.js','/style.css','/api/config','/api/providers/metaapi/status','/api/contracts']){
 const r=await fetch(new URL(path,base),{signal:AbortSignal.timeout(15000)});assert.ok(r.ok,`${path}: ${r.status}`);evidence.checks.push({path,status:r.status});
}
const config=await(await fetch(new URL('/api/config',base))).json();assert.equal(config.rules.deviationDirection,'reference-minus-primary');
for(const source of ['exness','easymarkets']){
 assert.ok(!config.sources.some(item=>item.id===source));
 assert.ok(!config.instruments.some(item=>item.source===source));
 assert.ok(!config.comparisons.some(item=>item.members.some(member=>member.source===source)));
 const [status,contracts]=await Promise.all([
  fetch(new URL('/api/providers/metaapi/status?source='+source,base)),
  fetch(new URL('/api/contracts?source='+source,base)).then(r=>r.json())
 ]);
 assert.equal(status.status,404,source+' provider remains accessible');
 assert.equal(contracts.total,0,source+' contracts remain visible');
 evidence.checks.push({retiredSource:source,providerStatus:status.status,visibleContracts:contracts.total});
}
const url=new URL('/api/stream',base);url.protocol=url.protocol==='https:'?'wss:':'ws:';url.searchParams.set('symbol',config.symbols[0]);
const ws=new WebSocket(url);await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{ws.close();reject(Error('WebSocket verification timed out'));},15000);ws.onmessage=e=>{try{const data=JSON.parse(e.data);assert.equal(data.type,'snapshot');assert.ok(Array.isArray(data.ticks));assert.ok(data.ticks.every(t=>t.source!=='exness'&&t.source!=='easymarkets'));evidence.checks.push({webSocket:'snapshot',ticks:data.ticks.length});clearTimeout(timeout);ws.close(1000);resolve();}catch(error){clearTimeout(timeout);ws.close();reject(error);}};ws.onerror=e=>{clearTimeout(timeout);reject(Error('WebSocket connection failed'));};});
console.log(JSON.stringify(evidence,null,2));
