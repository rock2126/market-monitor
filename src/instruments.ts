import {LEXAPP_OBJECT_NAME} from './providers/lexapp-settings';
import {METAAPI_SOURCES,providerObjectName,providerUrl} from './providers/metaapi-settings';
import type {Env} from './env';
import {exnessInstrumentCatalog,type ExnessInstrument,type MetaApiSpecification,EXNESS_INSTRUMENTS} from './providers/metaapi-model';
import {buildComparisons,type ComparisonInstrument} from './providers/comparison-model';
let cached:{key:string;until:number;instruments:ExnessInstrument[];comparisons:ComparisonInstrument[]}|undefined;
let pending:{key:string;promise:Promise<void>}|undefined;
let cacheGeneration=0;
export function invalidateInstrumentUniverse(){cacheGeneration++;cached=undefined;pending=undefined;}
export async function instrumentUniverse(env:Env){
 const key='comparisons-v2:'+(env.METAAPI_ACCOUNTS_JSON??env.METAAPI_ACCOUNT_ID??'')+(env.METAAPI_ACCOUNT_OVERRIDES_JSON??'')+env.SOURCES;
 if(!cached||cached.key!==key||Date.now()>cached.until){
  if(!pending||pending.key!==key){
   const generation=cacheGeneration;
   const promise=(async()=>{
  let instruments:ExnessInstrument[]=[];const catalogs:Record<string,MetaApiSpecification[]>={};
  await Promise.all([...METAAPI_SOURCES,'lexapp'].filter(id=>(JSON.parse(env.SOURCES) as {id:string}[]).some(s=>s.id===id)).map(async source=>{
   const response=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/catalog?'+new URLSearchParams({source}));
   if(!response.ok)throw new Error('无法读取品种目录');
   const data=await response.json() as {specifications:MetaApiSpecification[]};
   catalogs[source]=data.specifications;
  }));
  // Preserve configured source ordering even when catalog reads finish in a
  // different order. Concurrent page/status requests share this rebuild.
  for(const {id} of JSON.parse(env.SOURCES) as {id:string}[])if(catalogs[id])instruments.push(...exnessInstrumentCatalog(catalogs[id],id));
  const ordered=Object.fromEntries((JSON.parse(env.SOURCES) as {id:string}[]).filter(s=>catalogs[s.id]).map(s=>[s.id,catalogs[s.id]]));
  if(generation===cacheGeneration)cached={key,until:Date.now()+(instruments.length?15000:1000),instruments,comparisons:buildComparisons(ordered)};
   })();pending={key,promise};
  }
  const current=pending;try{await current.promise;}finally{if(pending===current)pending=undefined;}
 }
 if(!cached||cached.key!==key)throw Error('目录加载失败');
 const symbols=[...new Set([...env.SYMBOLS.split(',').map(s=>s.trim()),...cached.instruments.map(s=>s.id),...cached.comparisons.map(s=>s.id)])];
 return {symbols,instruments:cached.instruments,comparisons:cached.comparisons,comparisonSymbols:cached.comparisons.map(s=>s.id),comparisonSchema:2};
}
export async function watchComparison(env:Env,instrument:ComparisonInstrument,renew=true){
 const results=await Promise.allSettled(instrument.members.map(async member=>{
  if(member.source==='lexapp')return {source:'lexapp',...await watchApp(env,instrument.id,member.nativeSymbol,renew,true)};
  const provider=env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,member.source)));
  if(renew)await provider.fetch(providerUrl('/ensure',member.source),{method:'POST'});
  if(env.METAAPI_STREAMING==='true')return {source:member.source,...await watchStream(env,member.source,instrument.id,member.nativeSymbol,renew,true)};
  if(instrument.id in EXNESS_INSTRUMENTS){
   const status=await(await provider.fetch(providerUrl('/status',member.source))).json() as {phase:string;message:string;symbolErrors?:Record<string,string>};
   return {source:member.source,nativeSymbol:member.nativeSymbol,phase:status.symbolErrors?.[instrument.id]?'error':status.phase,message:status.symbolErrors?.[instrument.id]??status.message};
  }
  const room=env.METAAPI_SYMBOLS.get(env.METAAPI_SYMBOLS.idFromName('comparison:'+instrument.id+':'+member.source));
  const response=await room.fetch('https://symbol'+(renew?'/watch':'/status'),renew?{method:'POST',body:JSON.stringify({symbol:instrument.id,nativeSymbol:member.nativeSymbol,source:member.source,comparison:true})}:undefined);
  if(!response.ok)throw new Error('品种订阅失败');
  return {source:member.source,nativeSymbol:member.nativeSymbol,...await response.json() as Record<string,unknown>};
 }));
 const members=results.map((r,i)=>r.status==='fulfilled'?r.value:{source:instrument.members[i].source,nativeSymbol:instrument.members[i].nativeSymbol,phase:'error',message:'暂时无法读取，自动重试'});
 const active=members.filter(m=>['live','connected'].includes(String(m.phase))).length;
 return {symbol:instrument.id,phase:active===members.length?'live':active?'partial':'connecting',members,
  message:members.map(m=>`${m.source} / ${m.nativeSymbol}：${m.message??'等待读取'}`).join('；')};
}
export async function watchInstrument(env:Env,instrument:ExnessInstrument,renew=true):Promise<Record<string,unknown>>{
 if(instrument.source==='lexapp')return watchApp(env,instrument.id,instrument.nativeSymbol,renew);
 const provider=env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,instrument.source)));
 if(renew)await provider.fetch(providerUrl('/ensure',instrument.source),{method:'POST'});
 if(env.METAAPI_STREAMING==='true')return watchStream(env,instrument.source,instrument.id,instrument.nativeSymbol,renew);
 if(instrument.source==='exness'&&instrument.id in EXNESS_INSTRUMENTS){
  const status=await(await provider.fetch(providerUrl('/status',instrument.source))).json() as {phase:string;message:string;symbolErrors?:Record<string,string>};
  return {symbol:instrument.id,nativeSymbol:instrument.nativeSymbol,phase:status.symbolErrors?.[instrument.id]?'error':status.phase,message:status.symbolErrors?.[instrument.id]??status.message};
 }
 const room=env.METAAPI_SYMBOLS.get(env.METAAPI_SYMBOLS.idFromName(instrument.id));
 const response=await room.fetch('https://symbol'+(renew?'/watch':'/status'),renew?{method:'POST',body:JSON.stringify({symbol:instrument.id,nativeSymbol:instrument.nativeSymbol,source:instrument.source})}:undefined);
 return response.json();
}
async function watchApp(env:Env,symbol:string,nativeSymbol:string,renew:boolean,comparison=false){
 if(renew)await env.LEXAPP_CATALOG.get(env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/ensure',{method:'POST'});
 const room=env.LEXAPP_STREAM.get(env.LEXAPP_STREAM.idFromName(LEXAPP_OBJECT_NAME));
 const response=await room.fetch('https://app'+(renew?'/watch':'/status')+'?'+new URLSearchParams({symbol}),renew?{method:'POST',body:JSON.stringify({symbol,nativeSymbol,comparison})}:undefined);
 if(!response.ok)throw Error('App 行情订阅失败');return response.json() as Promise<Record<string,unknown>>;
}
async function watchStream(env:Env,source:string,symbol:string,nativeSymbol:string,renew:boolean,comparison=false){
 const room=env.METAAPI_STREAM.get(env.METAAPI_STREAM.idFromName(providerObjectName(env,source)));
 const url='https://stream'+(renew?'/watch':'/status')+'?'+new URLSearchParams({source,symbol});
 const response=await room.fetch(url,renew?{method:'POST',body:JSON.stringify({symbol,nativeSymbol,comparison})}:undefined);
 if(!response.ok)throw new Error('实时订阅不可用');
 return response.json() as Promise<Record<string,unknown>>;
}
