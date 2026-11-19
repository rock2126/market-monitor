export interface Observation {key:string;source:string;name:string;condition:string;bad:boolean|null;delayMs:number}
export interface Incident {key:string;source:string;name:string;condition:string;firstBadAt?:number;healthyAt?:number;active:boolean;openedAt?:number;lastObservedAt:number}
export interface AlertEvent {id:string;key:string;source:string;name:string;condition:string;kind:'alert'|'recovery'|'test';at:number;since:number;attempts:number;nextAt:number;deliveredAt?:number;error?:string}
export function transition(previous:Incident|undefined,observation:Observation,now:number,recoveryMs=60000):{incident:Incident;event?:AlertEvent}{
 const incident:Incident={...previous,key:observation.key,source:observation.source,name:observation.name,condition:observation.condition,active:previous?.active??false,lastObservedAt:now};
 if(observation.bad===null){incident.firstBadAt=undefined;incident.healthyAt=undefined;return {incident};}
 if(observation.bad){incident.healthyAt=undefined;incident.firstBadAt??=now;
  if(!incident.active&&now-incident.firstBadAt>=observation.delayMs){incident.active=true;incident.openedAt=now;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'alert',at:now,since:incident.firstBadAt,attempts:0,nextAt:now}};}
 }else{incident.firstBadAt=undefined;incident.healthyAt??=now;
  if(incident.active&&now-incident.healthyAt>=recoveryMs){incident.active=false;return {incident,event:{id:crypto.randomUUID(),key:incident.key,source:incident.source,name:incident.name,condition:incident.condition,kind:'recovery',at:now,since:incident.openedAt??now,attempts:0,nextAt:now}};}
 }
 return {incident};
}
export const ALERT_RULE_VERSION='lex-price-v2:';
export function observations(health:{source:string;name:string;enabled?:boolean;targets?:{symbol:string}[]}[],now:number,quotes:{symbol:string;source:string;bid:number;ask:number;time:number;received:number;changedAt?:number;original?:Record<string,unknown>}[]=[],thresholdBps=10):Observation[]{
 const app=health.find(h=>h.source==='lexapp');if(!app||app.enabled===false)return [];
 const rows:Observation[]=[];
 for(const {symbol} of app.targets??[]){
  const latest=new Map<string,typeof quotes[number]>();
  for(const q of quotes.filter(q=>q.symbol===symbol))if(!latest.has(q.source)||q.received>latest.get(q.source)!.received)latest.set(q.source,q);
  const own=latest.get('lexapp'),closed=own?.original?.marketStatus==='CLOSED';
  const peers=[...latest.values()].filter(q=>q.source!=='lexapp'&&now-q.time<=10000&&q.original?.stale!==true&&q.original?.marketStatus!=='CLOSED');
  const add=(type:string,condition:string,bad:boolean|null)=>rows.push({key:ALERT_RULE_VERSION+type+':'+symbol,source:'lexapp',name:app.name,condition,bad,delayMs:0});
  const age=own?now-(own.changedAt??own.time):0;
  add('stagnation','停价超过 10 秒：'+symbol,own&&!closed&&peers.length?age>10000:null);
  const valid=own&&!closed&&now-own.time<=10000&&own.original?.stale!==true;
  for(const peer of peers){
   const bps=own?Math.abs(((own.bid+own.ask)/(peer.bid+peer.ask)-1)*10000):0;
   add('deviation:'+peer.source,'中间价偏离超过 '+thresholdBps+' BPS：'+symbol+' / '+peer.source,valid?bps>thresholdBps:null);
  }
 }
 return rows;
}
