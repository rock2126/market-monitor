import {usablePrice} from './model.ts';
interface Quote {
 symbol:string; source:string; bid:number; ask:number; time:number; received:number; recentTicks?:number; changedAt?:number; observedPriceSince?:number; observedMove?:boolean; original?:Record<string,unknown>;
}
interface SourceTiming {source:string;received?:number;movedAt?:number;recentTicks?:number}
interface QuoteSnapshot {source:string; nativeSymbol:string; bid:number; ask:number; mid:number; time:number; received:number}
interface DeviationEvidence {
 symbol:string; lex:QuoteSnapshot; reference:QuoteSnapshot; signedBps:number; thresholdBps:number; skewMs:number;
}
interface StagnationEvidence {since:number; lastReceived:number; reference:string; referenceMovedAt:number}
export const ALERT_CONFIRM_MS=30000;
export const SYMBOL_QUIET_MS=15*60_000;
export const RECOVERY_CONFIRM_MS=120000;
const MAX_CHECK_GAP_MS=20000;
export const MAX_QUOTE_SKEW_MS=1000;
export interface Observation {key:string;source:string;name:string;condition:string;bad:boolean|null;delayMs:number;evidence?:DeviationEvidence;stagnation?:StagnationEvidence;timing?:SourceTiming[]}
export interface Incident {key:string;source:string;name:string;condition:string;firstBadAt?:number;healthyAt?:number;active:boolean;openedAt?:number;startedAt?:number;lastObservedAt:number}
export interface AlertEvent {id:string;key:string;source:string;name:string;condition:string;kind:'alert'|'recovery'|'test';at:number;since:number;healthySince?:number;attempts:number;nextAt:number;deliveredAt?:number;detailOnly?:boolean;episodeId?:string;items?:string[];quietSince?:number;error?:string;evidence?:DeviationEvidence;stagnation?:StagnationEvidence;timing?:SourceTiming[]}
export function transition(previous:Incident|undefined,observation:Observation,now:number,recoveryMs=RECOVERY_CONFIRM_MS):{incident:Incident;event?:AlertEvent}{
 const incident:Incident={...previous,key:observation.key,source:observation.source,name:observation.name,condition:observation.condition,active:previous?.active??false,lastObservedAt:now};
 if(previous && now-previous.lastObservedAt>MAX_CHECK_GAP_MS){
  delete incident.firstBadAt;
  delete incident.healthyAt;
 }
 if(observation.bad===null){incident.firstBadAt=undefined;incident.healthyAt=undefined;return {incident};}
 if(observation.bad){incident.healthyAt=undefined;incident.firstBadAt??=now;
  if(!incident.active&&now-incident.firstBadAt>=observation.delayMs){incident.active=true;incident.openedAt=now;incident.startedAt=observation.stagnation?.since??incident.firstBadAt;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'alert',at:now,since:incident.startedAt,attempts:0,nextAt:now,evidence:observation.evidence,stagnation:observation.stagnation,timing:observation.timing}};}
 }else{incident.firstBadAt=undefined;incident.healthyAt??=now;
  if(incident.active&&now-incident.healthyAt>=recoveryMs){incident.active=false;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'recovery',at:now,since:incident.startedAt??incident.openedAt??now,healthySince:incident.healthyAt,attempts:0,nextAt:now,evidence:observation.evidence,stagnation:observation.stagnation,timing:observation.timing}};}
 }
 return {incident};
}
export const ALERT_RULE_VERSION='lex-price-v2:';
function freshQuote(q:Quote,now:number){
 return Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.bid>0&&q.ask>=q.bid
  && now-q.time<=10000&&q.time<=now+2000&&now-q.received<=10000
  && usablePrice(q);
}

// Convert the decimal prices carried by the feed to integers with a common exponent.
// Comparing sums cancels the midpoint divisor and avoids rounding at exactly 10 BPS.
function commonPriceUnits(prices:number[]){
 const parts=prices.map(price=>{
  const [mantissa,exp='0']=String(price).split('e');
  const [whole,fraction='']=mantissa.split('.');
  return {digits:BigInt(whole+fraction),exponent:Number(exp)-fraction.length};
 });
 const exponent=Math.min(...parts.map(p=>p.exponent));
 return parts.map(p=>p.digits*10n**BigInt(p.exponent-exponent));
}

function snapshot(q:Quote):QuoteSnapshot{
 return {source:q.source,nativeSymbol:String(q.original?.nativeSymbol??q.symbol),bid:q.bid,ask:q.ask,
  mid:(q.bid+q.ask)/2,time:q.time,received:q.received};
}

function compareMidpoints(lex:Quote,reference:Quote,thresholdBps:number){
 const [lb,la,rb,ra]=commonPriceUnits([lex.bid,lex.ask,reference.bid,reference.ask]);
 const base=rb+ra,delta=lb+la-base;
 const [threshold,one]=commonPriceUnits([thresholdBps,1]);
 const bad=(delta<0n?-delta:delta)*10000n*one>threshold*base;
 const evidence:DeviationEvidence={symbol:lex.symbol,lex:snapshot(lex),reference:snapshot(reference),
  signedBps:Number(delta)/Number(base)*10000,thresholdBps,skewMs:Math.abs(lex.time-reference.time)};
 return {bad,evidence};
}

// Conditions in the event log can contain the original comparison ID.
export function alertDisplayText(text:string){
 return text.replace(/compare:[A-Za-z0-9%_.!~*'()-]+/g,id=>{
  try{
   const tuple=JSON.parse(decodeURIComponent(id.slice('compare:'.length)));
   if(Array.isArray(tuple)&&tuple.length===5){
    const [,code,,expiry,strike]=tuple;
    if(typeof code==='string'&&code.trim()){
     return [code,expiry&&'到期 '+expiry,strike!=null&&'行权价 '+strike].filter(Boolean).join(' · ');
    }
   }
  }catch{/* A malformed historical ID must not prevent alert delivery. */}
  return '未知品种';
 });
}

export function deviationLines(e:DeviationEvidence){
 const timestamp=(ms:number)=>new Date(ms).toISOString().replace('T',' ').replace('Z',' UTC');
 const quote=(q:QuoteSnapshot)=>q.source+' '+alertDisplayText(q.nativeSymbol)+' · Bid '+q.bid+' / Ask '+q.ask+' · 中间价 '+q.mid+' · '+timestamp(q.time);
 const direction=e.signedBps>0?'高于':e.signedBps<0?'低于':'等于';
 return ['Lex '+direction+' '+e.reference.source+' · 偏离 '+Number(Math.abs(e.signedBps).toPrecision(12))+' BPS · 源端时间差 '+e.skewMs+' ms',
  quote(e.lex),quote(e.reference)];
}

export function alertEvidenceLines(event:AlertEvent){
 const lines=event.evidence?deviationLines(event.evidence):[];
 const s=event.stagnation;

 const seconds=(ms:number)=>(Math.max(0,ms)/1000).toFixed(1);
 if(s){
  lines.push('Lex 报价在监控端已保持 '+seconds(event.at-s.since)+' 秒');
  if(!event.timing)lines.push('距最近收到 Tick '+seconds(event.at-s.lastReceived)+' 秒',
   s.reference+' 最近一次买价或卖价变动距检测 '+seconds(event.at-s.referenceMovedAt)+' 秒');
 }
 for(const t of event.timing??[]){
  const name=({lexapp:'Lex App ws',honorpro:'HonorPro',vantage:'Vantage',bybit:'Bybit'} as Record<string,string>)[t.source]??t.source;
  if(t.received===undefined){lines.push(name+' · 暂无 Tick 记录，最近变价时间未知');continue;}
  const move=t.movedAt===undefined?'尚无已确认变价':'最近变价距检测 '+seconds(event.at-t.movedAt)+' 秒';
  const count=t.recentTicks===undefined?'':' · 前 30 秒 '+(t.recentTicks>=500?'至少 ':'')+t.recentTicks+' 条 Tick';
  lines.push(name+' · '+move+' · 最近 Tick 距检测 '+seconds(event.at-t.received)+' 秒'+count);
 }
 return lines.length?lines:undefined;
}

function stagnationState(own:Quote|undefined,peers:Quote[],now:number):{bad:boolean|null;stagnation?:StagnationEvidence}{
 if(!own || !usablePrice(own) || own.observedPriceSince===undefined)return {bad:null};
 const freshPeers=peers.filter(p=>freshQuote(p,now));
 if(!freshPeers.length)return {bad:null};
 const since=own.observedPriceSince;
 if(now-since<=10000)return {bad:own.observedMove&&freshQuote(own,now)?false:null};
 const reference=freshPeers.find(p=>p.observedMove && p.observedPriceSince!==undefined
  && p.observedPriceSince>=now-10000 && p.observedPriceSince<=now && Math.abs(p.received-p.time)<=10000);
 if(!reference)return {bad:null};
 return {bad:true,stagnation:{since,lastReceived:own.received,reference:reference.source,referenceMovedAt:reference.observedPriceSince!}};
}

export function observations(health:{source:string;name:string;enabled?:boolean;targets?:{symbol:string}[]}[],now:number,quotes:Quote[]=[],thresholdBps=10):Observation[]{
 const app=health.find(h=>h.source==='lexapp');if(!app||app.enabled===false)return [];
 const rows:Observation[]=[];
 for(const {symbol} of app.targets??[]){
  const latest=new Map<string,Quote>();
  for(const q of quotes){
   if(q.symbol!==symbol)continue;
   const prev=latest.get(q.source);
   if(!prev||q.time>prev.time||(q.time===prev.time&&q.received>=prev.received))latest.set(q.source,q);
  }
  const timing:SourceTiming[]=[...new Set(['lexapp','honorpro',...latest.keys()])].map(source=>{
   const q=latest.get(source);
   const movedAt=q?.observedPriceSince;
   return {source,received:q?.received,recentTicks:q?.recentTicks,
    movedAt:q?.observedMove&&movedAt!==undefined&&movedAt<=now?movedAt:undefined};
  });
  const own=latest.get('lexapp');
  const peers=[...latest.values()].filter(q=>q.source!=='lexapp');
  const add=(type:string,condition:string,bad:boolean|null,evidence?:DeviationEvidence)=>rows.push({key:ALERT_RULE_VERSION+type+':'+symbol,source:'lexapp',name:app.name,condition,bad,delayMs:ALERT_CONFIRM_MS,evidence,timing});
  rows.push({key:ALERT_RULE_VERSION+'stagnation:'+symbol,source:'lexapp',name:app.name,
   condition:'停价超过 10 秒：'+symbol,timing,delayMs:ALERT_CONFIRM_MS,...stagnationState(own,peers,now)});
  for(const peer of peers){
   const comparable=own&&freshQuote(own,now)&&freshQuote(peer,now)&&Math.abs(own.time-peer.time)<=MAX_QUOTE_SKEW_MS;
   const result=comparable?compareMidpoints(own,peer,thresholdBps):undefined;
   add('deviation:'+peer.source,'中间价偏离超过 '+thresholdBps+' BPS：'+symbol+' / '+peer.source,result?.bad??null,result?.evidence);
  }
 }
 return rows;
}
