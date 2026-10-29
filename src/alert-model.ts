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
export function observations(health:{source:string;name:string;configured?:boolean;enabled?:boolean;connected?:boolean;phase?:string;activeSymbols?:number;lastPacketAt?:number;syncError?:string;targets?:{symbol:string;lastQuoteAt?:number;sourceStale?:boolean;marketStatus?:string}[];unavailable?:boolean}[],now:number):Observation[]{
 const rows:Observation[]=[];
 for(const h of health){const operational=h.enabled!==false&&(h.activeSymbols??0)>0;
  const add=(suffix:string,condition:string,bad:boolean|null,delayMs=120000)=>rows.push({key:h.source+':'+suffix,source:h.source,name:h.name,condition,bad,delayMs});
  add('status','行情来源状态无法读取',h.unavailable===true);
  if(h.unavailable)continue;
  add('connection','行情推送连接中断',operational?!h.connected:null);
  add('heartbeat','行情推送心跳超过 90 秒未更新',operational&&h.connected&&h.lastPacketAt!=null?now-h.lastPacketAt>90000:null);
  add('catalog','合约同步持续失败',h.syncError!=null,300000);
  for(const t of h.targets??[]){
   const others=health.filter(other=>other.source!==h.source).flatMap(other=>(other.targets??[]).filter(x=>x.symbol===t.symbol&&!x.sourceStale&&x.marketStatus!=='CLOSED'&&x.lastQuoteAt!=null&&now-x.lastQuoteAt<10000));
   const stale=Boolean(t.sourceStale)||t.lastQuoteAt==null||now-t.lastQuoteAt>60000;
   add('quote:'+t.symbol,'报价持续不可用：'+t.symbol,operational&&t.marketStatus!=='CLOSED'?(stale?others.length>=2?true:null:false):null);
  }
 }
 return rows;
}
