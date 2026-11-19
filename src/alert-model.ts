interface Quote {
 symbol:string; source:string; bid:number; ask:number; time:number; received:number; changedAt?:number; original?:Record<string,unknown>;
}
interface QuoteSnapshot {source:string; nativeSymbol:string; bid:number; ask:number; mid:number; time:number; received:number}
interface DeviationEvidence {
 symbol:string; lex:QuoteSnapshot; reference:QuoteSnapshot; signedBps:number; thresholdBps:number; skewMs:number;
}
export const MAX_QUOTE_SKEW_MS=1000;
export interface Observation {key:string;source:string;name:string;condition:string;bad:boolean|null;delayMs:number;evidence?:DeviationEvidence}
export interface Incident {key:string;source:string;name:string;condition:string;firstBadAt?:number;healthyAt?:number;active:boolean;openedAt?:number;lastObservedAt:number}
export interface AlertEvent {id:string;key:string;source:string;name:string;condition:string;kind:'alert'|'recovery'|'test';at:number;since:number;attempts:number;nextAt:number;deliveredAt?:number;error?:string;evidence?:DeviationEvidence}
export function transition(previous:Incident|undefined,observation:Observation,now:number,recoveryMs=60000):{incident:Incident;event?:AlertEvent}{
 const incident:Incident={...previous,key:observation.key,source:observation.source,name:observation.name,condition:observation.condition,active:previous?.active??false,lastObservedAt:now};
 if(observation.bad===null){incident.firstBadAt=undefined;incident.healthyAt=undefined;return {incident};}
 if(observation.bad){incident.healthyAt=undefined;incident.firstBadAt??=now;
  if(!incident.active&&now-incident.firstBadAt>=observation.delayMs){incident.active=true;incident.openedAt=now;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'alert',at:now,since:incident.firstBadAt,attempts:0,nextAt:now,evidence:observation.evidence}};}
 }else{incident.firstBadAt=undefined;incident.healthyAt??=now;
  if(incident.active&&now-incident.healthyAt>=recoveryMs){incident.active=false;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'recovery',at:now,since:incident.openedAt??now,attempts:0,nextAt:now,evidence:observation.evidence}};}
 }
 return {incident};
}
export const ALERT_RULE_VERSION='lex-price-v2:';
function freshQuote(q:Quote,now:number){
 return Number.isFinite(q.bid)&&Number.isFinite(q.ask)&&q.bid>0&&q.ask>=q.bid
  && now-q.time<=10000&&q.time<=now+2000&&now-q.received<=10000
  && q.original?.stale!==true&&q.original?.marketStatus!=='STALE'&&q.original?.marketStatus!=='CLOSED';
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

export function deviationLines(e:DeviationEvidence){
 const timestamp=(ms:number)=>new Date(ms).toISOString().replace('T',' ').replace('Z',' UTC');
 const quote=(q:QuoteSnapshot)=>q.source+' '+q.nativeSymbol+' · Bid '+q.bid+' / Ask '+q.ask+' · 中间价 '+q.mid+' · '+timestamp(q.time);
 const direction=e.signedBps>0?'高于':e.signedBps<0?'低于':'等于';
 return ['Lex '+direction+' '+e.reference.source+' · 偏离 '+Number(Math.abs(e.signedBps).toPrecision(12))+' BPS · 源端时间差 '+e.skewMs+' ms',
  quote(e.lex),quote(e.reference)];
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
  const own=latest.get('lexapp'),closed=own?.original?.marketStatus==='CLOSED';
  const peers=[...latest.values()].filter(q=>q.source!=='lexapp');
  const add=(type:string,condition:string,bad:boolean|null,evidence?:DeviationEvidence)=>rows.push({key:ALERT_RULE_VERSION+type+':'+symbol,source:'lexapp',name:app.name,condition,bad,delayMs:0,evidence});
  const age=own?now-(own.changedAt??own.time):0;
  add('stagnation','停价超过 10 秒：'+symbol,own&&!closed&&peers.some(q=>freshQuote(q,now))?age>10000:null);
  for(const peer of peers){
   const comparable=own&&freshQuote(own,now)&&freshQuote(peer,now)&&Math.abs(own.time-peer.time)<=MAX_QUOTE_SKEW_MS;
   const result=comparable?compareMidpoints(own,peer,thresholdBps):undefined;
   add('deviation:'+peer.source,'中间价偏离超过 '+thresholdBps+' BPS：'+symbol+' / '+peer.source,result?.bad??null,result?.evidence);
  }
 }
 return rows;
}
