import {TickReplay} from './tick-replay';
import {MetaRpcClient,RpcFailure,usesMetaRpc} from './providers/metarpc';
import {LEXAPP_OBJECT_NAME} from './providers/lexapp-settings';
import {METAAPI_SOURCES,providerObjectName,providerCatalogName,providerUrl} from './providers/metaapi-settings';
import {MetaApiRoom,MetaApiControlRoom,MetaApiCatalogRoom} from './providers/metaapi-room';
import {MetaApiSymbolRoom} from './providers/metaapi-symbol-room';
import {MetaApiStreamRoom,MetaApiLiveRoom} from './providers/metaapi-stream-room';
import {LexAppStreamRoom,LexAppLiveRoom} from './providers/lexapp-stream-room';
import {LexAppCatalogRoom,LexAppCatalogControlRoom} from './providers/lexapp-catalog-room';
import {instrumentUniverse,watchInstrument,watchComparison,invalidateInstrumentUniverse} from './instruments';
import type {Env} from './env';
import {portal} from './portal';
import {LarkAlertRoom} from './lark-alerts';
export {LarkAlertRoom};
export {MetaApiRoom,MetaApiControlRoom,MetaApiCatalogRoom,MetaApiSymbolRoom,MetaApiStreamRoom,MetaApiLiveRoom};
export {LexAppStreamRoom,LexAppLiveRoom,LexAppCatalogRoom,LexAppCatalogControlRoom};
import { ContractRoom, ContractStoreRoom, MarketContractStoreRoom, validateContracts } from './contracts';
export { ContractRoom, ContractStoreRoom, MarketContractStoreRoom };
import { DurableObject } from 'cloudflare:workers';
import { parseTick, recordPriceChange, type Tick } from './model';
export class QuoteRoom extends DurableObject<Env> {
  private replay:TickReplay;
  private ticks: Tick[] = [];
  private activeSources?:Set<string>;
  private sourceResets=new Map<string,number>();
  private visibleTicks(){
    const enabled=this.activeSources??new Set((JSON.parse(this.env.SOURCES) as {id:string}[]).map(s=>s.id));
    return this.ticks.filter(t=>enabled.has(t.source));
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.replay=new TickReplay(ctx.storage.sql);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('monitor-ping','{"type":"heartbeat"}'));
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS ticks (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, payload TEXT NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS histories (source TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS source_resets (source TEXT PRIMARY KEY, received_after INTEGER NOT NULL)');
    this.sourceResets=new Map([...ctx.storage.sql.exec<{source:string;received_after:number}>('SELECT source,received_after FROM source_resets')].map(r=>[r.source,r.received_after]));
    const enabled=new Set((JSON.parse(env.SOURCES) as {id:string}[]).map(s=>s.id));
    const histories=[...ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM histories')];
    if(histories.length)this.ticks=histories.flatMap(row=>JSON.parse(row.payload) as Tick[]).filter(t=>enabled.has(t.source));
    else {
      const legacy:Tick[]=[...ctx.storage.sql.exec<{payload:string}>('SELECT payload FROM ticks ORDER BY id')].map(row=>JSON.parse(row.payload));
      this.ticks=legacy.filter(t=>enabled.has(t.source));
      if(legacy.length)ctx.storage.transactionSync(()=>{
        for(const source of new Set(legacy.map(t=>t.source)))ctx.storage.sql.exec('INSERT OR REPLACE INTO histories VALUES(?,?)',source,JSON.stringify(legacy.filter(t=>t.source===source).slice(-500)));
        ctx.storage.sql.exec('DELETE FROM ticks');
      });
    }
    this.ticks.sort((a,b)=>a.received-b.received);
  }
  private latest(at:number){
      const latest=new Map<string,Tick>();
      const counts=new Map<string,number>();
      for(const tick of this.visibleTicks()){
        if(tick.received>at)continue;
        latest.set(tick.source,tick);
        if(tick.received>=at-30000)counts.set(tick.source,(counts.get(tick.source)??0)+1);
      }
      return [...latest.values()].map(t=>({...t,recentTicks:counts.get(t.source)??0}));
  }
  private ingest(incoming:Tick[]){
      const pending=[...this.ticks];
      const accepted: Tick[] = [];
      const enabled=this.activeSources??new Set((JSON.parse(this.env.SOURCES) as {id:string}[]).map(s=>s.id));
      for (const tick of incoming) {
        if(!enabled.has(tick.source))continue;
        if(tick.received<=(this.sourceResets.get(tick.source)??-Infinity))continue;
        const last = pending.filter(t => t.source === tick.source).at(-1);
        if (last && tick.time < last.time) continue;
        if (pending.some(t=>t.source===tick.source && (tick.eventId ? t.eventId===tick.eventId : t.time===tick.time && t.bid===tick.bid && t.ask===tick.ask))) continue;
        recordPriceChange(tick,last);
        pending.push(tick);accepted.push(tick);
      }
      // Keep independent per-source histories, so a fast feed cannot evict a slow feed.
      const kept: Tick[] = [];
      for (const id of enabled) kept.push(...pending.filter(t => t.source === id).slice(-500));
      const committed = kept.sort((a,b) => a.received-b.received);
      this.ctx.storage.transactionSync(()=>{
        this.replay.append(accepted);
        // One bounded history row per source avoids scanning 500 old rows on every tick.
        // Updating payload leaves the source index untouched (one billed row
        // instead of the two written by REPLACE). Each accepted batch still
        // commits its bounded history before publishing to clients.
        for(const source of new Set(accepted.map(t=>t.source)))this.ctx.storage.sql.exec('INSERT INTO histories VALUES(?,?) ON CONFLICT(source) DO UPDATE SET payload=excluded.payload',source,JSON.stringify(committed.filter(t=>t.source===source)));
      });
      this.ticks=committed;
      const message = JSON.stringify({type:'ticks', ticks:accepted, serverTime:Date.now()});
      for (const ws of this.ctx.getWebSockets().filter(ws=>ws.deserializeAttachment()?.role!=='ingest')) { try { ws.send(message); } catch { ws.close(1011); } }
  }
  async fetch(request: Request): Promise<Response> {
    const replayUrl=new URL(request.url);
    if(replayUrl.pathname==='/record'&&request.method==='POST'){
      const {id,at}=await request.json<{id:string;at:number}>();
      this.ctx.storage.transactionSync(()=>this.replay.start(id,at,this.visibleTicks()));
      return Response.json({recorded:true});
    }
    if(replayUrl.pathname==='/replay')return this.replay.page(replayUrl.searchParams.get('id')??'',Number(replayUrl.searchParams.get('cursor')??0));
    if(new URL(request.url).pathname==='/clear-source'&&request.method==='POST'){
      const {source}=await request.json() as {source:string};
      if(typeof source!=='string'||!/^[a-z0-9_-]{1,64}$/.test(source))return new Response('Invalid source',{status:400});
      const removed=this.ticks.filter(t=>t.source===source).length,cutoff=Date.now();
      this.ctx.storage.transactionSync(()=>{
        this.ctx.storage.sql.exec('DELETE FROM histories WHERE source=?',source);
        this.ctx.storage.sql.exec('DELETE FROM ticks WHERE source=?',source);
        this.ctx.storage.sql.exec('INSERT OR REPLACE INTO source_resets VALUES(?,?)',source,cutoff);
      });
      this.sourceResets.set(source,cutoff);this.ticks=this.ticks.filter(t=>t.source!==source);
      const snapshot=JSON.stringify({type:'snapshot',ticks:this.visibleTicks(),resetSource:source,serverTime:Date.now()});
      for(const ws of this.ctx.getWebSockets().filter(ws=>ws.deserializeAttachment()?.role!=='ingest')){try{ws.send(snapshot);}catch{ws.close(1011);}}
      return Response.json({removed});
    }
    // A running object can retain an older environment after a source is retired.
    // The public Worker supplies its current allowlist on every snapshot/stream.
    const allowed=new URL(request.url).searchParams.get('allowed');
    if(allowed!==null){
      let sources:unknown;try{sources=JSON.parse(allowed);}catch{return new Response('Invalid source filter',{status:400});}
      if(!Array.isArray(sources)||!sources.every(s=>typeof s==='string'))return new Response('Invalid source filter',{status:400});
      this.activeSources=new Set(sources);
    }
    if (request.method === 'POST') {
      this.ingest(await request.json() as Tick[]);
      return Response.json({accepted:true});
    }
    if(replayUrl.pathname==='/ingest-stream'&&request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
      const pair=new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1],['ingest']);
      pair[1].serializeAttachment({role:'ingest'});
      pair[1].send(JSON.stringify({type:'ingest-ready',protocol:1}));
      return new Response(null,{status:101,webSocket:pair[0]});
    }
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].send(JSON.stringify({type:'snapshot',ticks:this.visibleTicks(),serverTime:Date.now()}));
      return new Response(null, {status:101,webSocket:pair[0]});
    }
    if(replayUrl.pathname==='/latest')return Response.json({ticks:this.latest(Number(replayUrl.searchParams.get('at'))||Date.now())});
    return Response.json({ticks:this.visibleTicks(),serverTime:Date.now()});
  }
  webSocketMessage(ws:WebSocket,message:string|ArrayBuffer){
    if(ws.deserializeAttachment()?.role!=='ingest')return;
    let id:string|undefined;
    try{
      const packet=JSON.parse(typeof message==='string'?message:new TextDecoder().decode(message));
      if(typeof packet.id!=='string'||packet.id.length>100)throw Error('Invalid quote request');
      id=packet.id;
      if(Number.isFinite(packet.readAt)){ws.send(JSON.stringify({id,ok:true,ticks:this.latest(packet.readAt)}));return;}
      if(!Array.isArray(packet.ticks)||!packet.ticks.length||packet.ticks.length>1000)throw Error('Invalid quote batch');
      this.ingest(packet.ticks);
      // The storage output gate holds this acknowledgement until commit.
      ws.send(JSON.stringify({id,ok:true}));
    }catch{ws.send(JSON.stringify({id,ok:false}));}
  }
  webSocketClose(ws: WebSocket) { ws.close(1000, "Connection closed"); }
}
export class MarketQuoteRoom extends QuoteRoom {}
export default {
  async scheduled(_event:ScheduledController,env:Env,ctx:ExecutionContext){
    if(env.LARK_ALERTS_ENABLED==='true'){
      const room=env.ALERTS.get(env.ALERTS.idFromName('monitor'));
      for(const path of ['/check','/renew-watch']){
        ctx.waitUntil(room.fetch('https://alerts'+path,{method:'POST'}).then(r=>{if(!r.ok)throw Error('Scheduled alert task failed');}));
      }
    }
  },
  async fetch(request: Request, env: Env, ctx:ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if(url.pathname.startsWith('/api/portal/'))return portal(request,env);
    if(url.pathname==='/api/alerts/test'&&request.method==='POST'){
      if(!env.INGEST_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.INGEST_TOKEN}`)return Response.json({error:'Unauthorized'},{status:401});
      return env.ALERTS.get(env.ALERTS.idFromName('monitor')).fetch('https://alerts/test',{method:'POST'});
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const sources = JSON.parse(env.SOURCES) as {id:string;name:string;contractSync?:boolean}[];
    const symbols = env.SYMBOLS.split(',').map(s => s.trim());
    const headers = {'Cache-Control':'no-store'};
    if(url.pathname.startsWith('/api/metarpc/')&&request.method==='GET'){
      const source=url.searchParams.get('source')??'',symbol=url.searchParams.get('symbol')??'',action=url.pathname.slice('/api/metarpc/'.length);
      if(!usesMetaRpc(env,source)||!['diagnostics','economics','profit','depth'].includes(action))return Response.json({error:'未知来源或操作'},{status:404});
      if(symbol||action!=='diagnostics'){
        const lookup=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/lookup?'+new URLSearchParams({source,symbol}));
        if(!lookup.ok||!symbol)return Response.json({error:'请选择此来源的原生合约'},{status:400});
      }
      try{
        if(action==='diagnostics')return env.METAAPI_STREAM.get(env.METAAPI_STREAM.idFromName(providerObjectName(env,source)))
          .fetch(providerUrl('/diagnostics',source)+'&'+new URLSearchParams({native:symbol}));
        const client=new MetaRpcClient(env,source);
        if(action==='profit'){
          const side=url.searchParams.get('side')??'',values=['volume','openPrice','closePrice'].map(k=>Number(url.searchParams.get(k)));
          if(!['buy','sell'].includes(side)||values.some(n=>!Number.isFinite(n)||n<=0))return Response.json({error:'请选择方向并输入有效的正数手数和价格'},{status:400});
          return Response.json(await client.profit(symbol,side,values[0],values[1],values[2]),{headers});
        }
        return Response.json(action==='depth'?await client.depth(symbol):await client.economics(symbol),{headers});
      }catch(e){return Response.json({error:e instanceof Error?e.message:'查询失败'},{status:e instanceof RpcFailure?e.status:502,headers});}
    }
    if(url.pathname==='/api/watch'||url.pathname==='/api/quote-status'){
      try{
        const renew=url.pathname==='/api/watch';
        if(request.method!==(renew?'POST':'GET'))return new Response('Method not allowed',{status:405});
        let symbol=url.searchParams.get('symbol');
        if(renew){const body=await request.text();if(body.length>4096)throw new Error('Invalid request');symbol=JSON.parse(body).symbol;}
        if(typeof symbol!=='string'||symbol.length>128)throw new Error('Invalid symbol');
        const universe=await instrumentUniverse(env),instrument=universe.instruments.find(s=>s.id===symbol);
        if(!universe.symbols.includes(symbol))return Response.json({error:'Unknown symbol'},{status:404,headers});
        const comparison=universe.comparisons.find(s=>s.id===symbol);
        return Response.json(comparison?await watchComparison(env,comparison,renew):instrument?await watchInstrument(env,instrument,renew):{symbol,phase:'unavailable',message:'该品种未映射到已接入的 MT5 合约'}, {headers});
      }catch{return Response.json({error:'无法读取所选品种状态'},{status:400,headers});}
    }
    if(url.pathname.startsWith('/api/providers/lexapp/')){
      if(!sources.some(s=>s.id==='lexapp'))return Response.json({error:'Unknown provider'},{status:404,headers});
      const action=url.pathname.split('/').at(-1),catalog=env.LEXAPP_CATALOG.get(env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)),stream=env.LEXAPP_STREAM.get(env.LEXAPP_STREAM.idFromName(LEXAPP_OBJECT_NAME));
      if(action==='status'&&request.method==='GET'){
        const [c,s]=await Promise.all([catalog.fetch('https://catalog/status').then(r=>r.json()),stream.fetch('https://app/status').then(r=>r.json())]) as [Record<string,unknown>,Record<string,unknown>];
        return Response.json({...s,configured:c.configured,enabled:c.enabled,catalogCount:c.catalogCount,lastContractAt:c.lastContractAt,contractSync:{phase:c.phase,message:c.message},syncError:c.phase==='error'?c.message:undefined},{headers});
      }
      if(!env.INGEST_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.INGEST_TOKEN}`)return Response.json({error:'Unauthorized'},{status:401,headers});
      if(action==='reset'&&request.method==='POST'){
        const text=await request.text();if(text.length>700000)return new Response('Payload too large',{status:413});
        let requested:unknown=[];try{requested=text?JSON.parse(text).symbols??[]:[];}catch{return Response.json({error:'Invalid reset request'},{status:400});}
        if(!Array.isArray(requested)||requested.length>5000||!requested.every(s=>typeof s==='string'&&s.length>0&&s.length<=128))return Response.json({error:'Invalid reset symbols'},{status:400});
        const universe=await instrumentUniverse(env);
        const catalogReset=await catalog.fetch('https://catalog/reset',{method:'POST'});if(!catalogReset.ok)return Response.json({error:'App catalog reset failed',stage:'catalog',upstreamStatus:catalogReset.status},{status:502,headers});
        const streamReset=await stream.fetch('https://app/reset',{method:'POST'});if(!streamReset.ok)return Response.json({error:'App subscription reset failed',stage:'stream',upstreamStatus:streamReset.status},{status:502,headers});
        const reset=await streamReset.json() as {symbols:string[];clearedTargets:number};
        const symbols=[...new Set([...requested as string[],...reset.symbols,...universe.instruments.filter(i=>i.source==='lexapp').map(i=>i.id),...universe.comparisons.filter(c=>c.members.some(m=>m.source==='lexapp')).map(c=>c.id)])];
        const cleared=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/clear-source',{method:'POST',body:JSON.stringify({source:'lexapp'})});if(!cleared.ok)return Response.json({error:'App contract cleanup failed',stage:'contracts',upstreamStatus:cleared.status},{status:502,headers});
        const clearedContracts=await cleared.json() as {removed:number};if(!Number.isInteger(clearedContracts.removed))return Response.json({error:'App contract cleanup was not acknowledged',stage:'contracts'},{status:502,headers});
        invalidateInstrumentUniverse();let clearedTicks=0;
        for(let i=0;i<symbols.length;i+=8){
          const results=await Promise.all(symbols.slice(i,i+8).map(async symbol=>{const r=await env.QUOTES.get(env.QUOTES.idFromName(symbol)).fetch('https://room/clear-source',{method:'POST',body:JSON.stringify({source:'lexapp'})});if(!r.ok)throw Error('App quote cleanup failed');return r.json() as Promise<{removed:number}>;}));
          clearedTicks+=results.reduce((n,r)=>n+r.removed,0);
        }
        return Response.json({ok:true,enabled:false,clearedTargets:reset.clearedTargets,clearedQuoteRooms:symbols.length,clearedTicks,...clearedContracts},{headers});
      }
      if(!['start','stop'].includes(action??'')||request.method!=='POST')return new Response('Not found',{status:404});
      await catalog.fetch('https://catalog/'+action,{method:'POST'});if(action==='stop')await stream.fetch('https://app/stop',{method:'POST'});
      return Response.json({enabled:action==='start'});
    }
    if((url.pathname.startsWith('/api/providers/metaapi/')||url.pathname.startsWith('/api/providers/metarpc/'))){
      const action=url.pathname.split('/').at(-1),source=url.searchParams.get('source')??METAAPI_SOURCES.find(id=>sources.some(s=>s.id===id))??'';
      if(!METAAPI_SOURCES.includes(source as typeof METAAPI_SOURCES[number])||!sources.some(s=>s.id===source))return Response.json({error:'Unknown provider'},{status:404,headers});
      if(action==='status'&&request.method==='GET')return env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,source))).fetch(providerUrl('/status',source));
      if(!env.INGEST_TOKEN||request.headers.get('Authorization')!==`Bearer ${env.INGEST_TOKEN}`)return Response.json({error:'Unauthorized'},{status:401,headers});
      if(action==='reset'&&request.method==='POST'){
        const text=await request.text();if(text.length>700000)return new Response('Payload too large',{status:413});
        let requested:unknown=[];try{requested=text?JSON.parse(text).symbols??[]:[];}catch{return Response.json({error:'Invalid reset request'},{status:400});}
        if(!Array.isArray(requested)||requested.length>5000||!requested.every(s=>typeof s==='string'&&s.length>0&&s.length<=128))return Response.json({error:'Invalid reset symbols'},{status:400});
        const universe=await instrumentUniverse(env);
        const resetSymbols=[...new Set([...requested as string[],...symbols,...universe.instruments.filter(i=>i.source===source).map(i=>i.id),...universe.comparisons.filter(c=>c.members.some(m=>m.source===source)).map(c=>c.id)])];
        const reset=await env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,source))).fetch(providerUrl('/reset',source),{method:'POST'});
        if(!reset.ok)return Response.json({error:'Provider reset failed'},{status:502,headers});
        const cleared=await env.CONTRACTS.get(env.CONTRACTS.idFromName('all')).fetch('https://contracts/clear-source',{method:'POST',body:JSON.stringify({source})});
        if(!cleared.ok)return Response.json({error:'Contract cleanup failed'},{status:502,headers});
        const clearedContracts=await cleared.json() as {removed:number};invalidateInstrumentUniverse();let clearedTicks=0;
        for(let i=0;i<resetSymbols.length;i+=8){
          const results=await Promise.all(resetSymbols.slice(i,i+8).map(async symbol=>{const r=await env.QUOTES.get(env.QUOTES.idFromName(symbol)).fetch('https://room/clear-source',{method:'POST',body:JSON.stringify({source})});if(!r.ok)throw Error('Quote cleanup failed');return r.json() as Promise<{removed:number}>;}));
          clearedTicks+=results.reduce((n,r)=>n+r.removed,0);
        }
        return Response.json({ok:true,enabled:false,clearedQuoteRooms:resetSymbols.length,clearedTicks,clearedContracts:clearedContracts.removed},{headers});
      }
      if(action==='import'&&request.method==='POST'){
        const body=await request.text();if(body.length>2_000_000)return new Response('Payload too large',{status:413});
        try{return await env.METAAPI_CATALOG.get(env.METAAPI_CATALOG.idFromName(providerCatalogName(env,source))).fetch(providerUrl('/import',source),{method:'POST',body});}
        catch{return Response.json({error:'合约目录导入失败，请重试'},{status:502,headers});}
      }
      if(!['start','stop'].includes(action??'')||request.method!=='POST')return Response.json({error:'Not found'},{status:404,headers});
      try{return await env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,source))).fetch(providerUrl('/'+action,source),{method:'POST'});}
      catch(error){return Response.json({error:error instanceof Error?error.message:'Provider action failed'},{status:502,headers});}
    }
    if (url.pathname.startsWith('/api/contracts')) {
      const store = env.CONTRACTS.get(env.CONTRACTS.idFromName('all'));
      if(['/api/contracts/detail','/api/contracts/margin'].includes(url.pathname)&&request.method==='GET'){
        const source=url.searchParams.get('source')??'',symbol=url.searchParams.get('symbol')??'';
        if(!usesMetaRpc(env,source))return Response.json({error:'未知 MetaRPC 来源'},{status:404,headers});
        const room=env.METAAPI_CATALOG.get(env.METAAPI_CATALOG.idFromName('details-v1:'+providerCatalogName(env,source)));
        const path=url.pathname==='/api/contracts/margin'?'/contract-margin':'/contract-detail';
        const result=await room.fetch('https://catalog'+path+'?'+new URLSearchParams({source,symbol}));
        return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}});
      }
      if (url.pathname === '/api/contracts' && request.method === 'GET') {
        const query=new URL('https://contracts/'+url.search);query.searchParams.set('allowed',JSON.stringify(sources.map(s=>s.id)));
        const limit=Math.min(20000,Math.max(1,Number(query.searchParams.get('limit'))||100));
        if(limit>500){
          const offset=Math.max(0,Number(query.searchParams.get('offset'))||0);let sent=0,started=false,finished=false;
          const encoder=new TextEncoder();
          const stream=new ReadableStream({async pull(controller){
            if(finished){controller.close();return;}
            try{
              query.searchParams.set('limit',String(Math.min(500,limit-sent)));query.searchParams.set('offset',String(offset+sent));
              const response=await store.fetch(new Request(query));if(!response.ok)throw Error('Catalog read failed');
              const data=await response.json() as {total:number;rows:unknown[]};
              const prefix=started?(data.rows.length?',':''):`{"total":${data.total},"rows":[`;
              sent+=data.rows.length;finished=!data.rows.length||sent>=limit||offset+sent>=data.total;started=true;
              controller.enqueue(encoder.encode(prefix+data.rows.map(row=>JSON.stringify(row)).join(',')+(finished?']}':'')));
              if(finished)controller.close();
            }catch(error){controller.error(error);}
          }});
          return new Response(stream,{headers:{...headers,'Content-Type':'application/json','X-Contract-Attributes':'1'}});
        }
        const response=await store.fetch(new Request(query));
        if(!response.ok)return response;
        return new Response(response.body,{headers:{...headers,'Content-Type':'application/json','X-Contract-Attributes':'1'}});
      }
      if (!env.INGEST_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.INGEST_TOKEN}`) return Response.json({error:'需要采集管理令牌'}, {status:401});
      try {
        if (['/api/contracts/jobs','/api/contracts/status'].includes(url.pathname) && request.method === 'GET') {
          const result=await store.fetch('https://contracts/jobs');const data=await result.json() as {jobs:{source:string}[]};
          return Response.json({jobs:data.jobs.filter(j=>sources.some(s=>s.id===j.source))},{headers});
        }
        if (request.method !== 'POST') return new Response('Method not allowed',{status:405});
        const body = await request.text();
        if(body.length>8_000_000) return new Response('Payload too large',{status:413});
        const data = JSON.parse(body);
        let path:string;
        if(url.pathname==='/api/contracts/ingest') {
          if(!sources.some(s=>s.id===data.source))throw new Error('unknown source');
          data.contracts=validateContracts(data.contracts,data.source);path='/replace';
        } else if(url.pathname==='/api/contracts/sync') {
          if(!Array.isArray(data.sources)||!data.sources.length||!data.sources.every((id:unknown)=>sources.some(s=>s.id===id)))throw new Error('invalid sources');
          if(!data.sources.every((id:string)=>sources.some(s=>s.id===id&&s.contractSync)))throw new Error('source does not support contract sync');
          if(!Array.isArray(data.symbols)||data.symbols.length>20000||!data.symbols.every((s:unknown)=>typeof s==='string'&&s.length<=128))throw new Error('invalid symbols');
          path='/sync';
          if(data.sources.includes('lexapp'))ctx.waitUntil(env.LEXAPP_CATALOG.get(env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/ensure',{method:'POST'}).then(()=>undefined));
          for(const source of METAAPI_SOURCES.filter(id=>data.sources.includes(id)))ctx.waitUntil(env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,source))).fetch(providerUrl('/ensure',source),{method:'POST'}).then(()=>undefined));
        } else if(['/api/contracts/ack','/api/contracts/claim','/api/contracts/progress'].includes(url.pathname)) {
          if(typeof data.source!=='string'||typeof data.id!=='string')throw new Error('invalid job identity');
          path=url.pathname.replace('/api/contracts','');
        } else return new Response('Not found',{status:404});
        return store.fetch('https://contracts'+path,{method:'POST',body:JSON.stringify(data)});
      }catch(e){return Response.json({error:e instanceof Error?e.message:'Invalid request'},{status:400});}
    }
    if (url.pathname === '/api/config' && request.method === 'GET') {
      // Attribute navigation only needs the source list; avoid transferring the
      // entire 12k-instrument comparison/search index before loading its rows.
      const universe=url.searchParams.get('view')==='summary'?{}:await instrumentUniverse(env);
      if(sources.some(s=>s.id==='lexapp'))ctx.waitUntil(env.LEXAPP_CATALOG.get(env.LEXAPP_CATALOG.idFromName(LEXAPP_OBJECT_NAME)).fetch('https://catalog/ensure',{method:'POST'}).then(()=>undefined));
      if(env.METAAPI_TOKEN||env.METARPC_API_KEY)for(const source of METAAPI_SOURCES.filter(id=>sources.some(s=>s.id===id)))ctx.waitUntil(env.METAAPI.get(env.METAAPI.idFromName(providerObjectName(env,source))).fetch(providerUrl('/ensure',source),{method:'POST'}).then(()=>undefined));
      return Response.json({sources,...universe,defaults:{symbol:(env.METAAPI_TOKEN||env.METARPC_API_KEY)&&symbols.includes('XAUUSD')?'XAUUSD':symbols[0],primary:sources.some(s=>s.id==='honorpro')?'honorpro':sources[0]?.id},rules:{staleAfterMs:10000,futureToleranceMs:2000,deviationDirection:'reference-minus-primary',latency:'worker-received-minus-source-time',stagnation:'last-bid-or-ask-change',conversion:'explicit-mapping-only'}}, {headers});
    }
    if (url.pathname === '/api/ingest' && request.method === 'POST') {
      if (!env.INGEST_TOKEN) return Response.json({error:'Ingestion is not configured'}, {status:503});
      if (request.headers.get('Authorization') !== `Bearer ${env.INGEST_TOKEN}`) return Response.json({error:'Unauthorized'}, {status:401});
      if (Number(request.headers.get('Content-Length')) > 131072) return new Response('Payload too large',{status:413});
      try {
        const body = await request.text();
        if (body.length > 131072) return new Response('Payload too large',{status:413});
        const raw = JSON.parse(body);
        if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new Error('expected 1–200 ticks');
        const allowed=(await instrumentUniverse(env)).symbols;
        const ticks = raw.map(t => parseTick(t,sources.map(s=>s.id),allowed));
        for (const symbol of new Set(ticks.map(t=>t.symbol))) {
          const room = env.QUOTES.get(env.QUOTES.idFromName(symbol));
          const result = await room.fetch('https://room/',{method:'POST',body:JSON.stringify(ticks.filter(t=>t.symbol===symbol))});
          if (!result.ok) throw new Error('storage failed');
        }
        return Response.json({accepted:ticks.length},{headers});
      } catch (e) { return Response.json({error:e instanceof Error ? e.message : 'Invalid request'}, {status:400,headers}); }
    }
    if (['/api/stream','/api/snapshot','/api/events'].includes(url.pathname) && request.method === 'GET') {
      const symbol = url.searchParams.get('symbol') ?? symbols[0];
      const catalog=instrumentUniverse(env);
      // Configured symbols can reconnect to their quote room while the catalog loads.
      if(!symbols.includes(symbol)&&!(await catalog).symbols.includes(symbol)){
        return Response.json({error:'Unknown symbol'},{status:400});
      }
      ctx.waitUntil(catalog.then(async universe=>{
        if(!env.METAAPI_TOKEN&&!env.METARPC_API_KEY)return;
        const comparison=universe.comparisons.find(s=>s.id===symbol);
        if(comparison){await watchComparison(env,comparison);return;}
        const instrument=universe.instruments.find(s=>s.id===symbol);
        if(instrument)await watchInstrument(env,instrument);
      }));
      const roomUrl=new URL(request.url);roomUrl.searchParams.set('allowed',JSON.stringify(sources.map(s=>s.id)));
      const room=env.QUOTES.get(env.QUOTES.idFromName(symbol));
      if(url.pathname==='/api/events'){
        const upstream=await room.fetch(roomUrl.toString(),{headers:{Upgrade:'websocket'}});
        const ws=upstream.webSocket;
        if(!ws)return new Response('Quote stream unavailable',{status:503});
        const encoder=new TextEncoder();
        let heartbeat:ReturnType<typeof setInterval>;
        const body=new ReadableStream<Uint8Array>({
          start(controller){
            let closed=false;
            const finish=()=>{
              if(closed)return;
              closed=true;clearInterval(heartbeat);
              try{controller.close();}catch{/* client left */}
            };
            ws.addEventListener('message',event=>{
              if(closed||typeof event.data!=='string')return;
              const prefix=event.data==='{"type":"heartbeat"}'?'event: heartbeat\n':'';
              try{controller.enqueue(encoder.encode(prefix+'data: '+event.data+'\n\n'));}
              catch{finish();ws.close(1000);}
            });
            ws.addEventListener('close',finish);ws.addEventListener('error',finish);
            ws.accept();
            heartbeat=setInterval(()=>{try{ws.send('monitor-ping');}catch{finish();}},10000);
          },
          cancel(){clearInterval(heartbeat);ws.close(1000);}
        });
        return new Response(body,{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store, no-transform'}});
      }
      const response = await room.fetch(new Request(roomUrl,request));
      if (response.status === 101) return response;
      return new Response(response.body,{status:response.status,headers:{...Object.fromEntries(response.headers),...headers}});
    }
    return Response.json({error:'Not found'},{status:404});
  }
} satisfies ExportedHandler<Env>;
