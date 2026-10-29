// MetaApi's published SDK uses Engine.IO 3 + Socket.IO events, protocol=3,
// with indexed sticky-socket envelopes. Only read-only subscription RPCs exist here.
export const streamRequests=new Set(['subscribe','synchronize','subscribeToMarketData','unsubscribeFromMarketData','refreshMarketDataSubscriptions','unsubscribe']);
export function streamUrl(region:string,domain:string,token:string,instance=0){
 if(!/^[a-z0-9-]+$/.test(region)||!/^(?:[a-z0-9-]+\.)*agiliumtrade\.ai$/.test(domain)||![0,1].includes(instance))throw new Error('Invalid streaming endpoint');
 const url=new URL(`https://mt-client-api-v1.${region}-${instance?'b':'a'}.${domain}/ws/`);
 url.search=new URLSearchParams({EIO:'3',transport:'websocket','auth-token':token,clientId:String(Math.random()),protocol:'3',stickySocketConnectionId:crypto.randomUUID().replaceAll('-','')}).toString();
 return url;
}
export function streamRequest(body:Record<string,unknown>,accountId:string,sessionId:string,index:number,instance=0){
 if(!streamRequests.has(String(body.type)))throw new Error('Unsupported streaming operation');
 return '42'+JSON.stringify(['request',{index,data:[{...body,accountId,application:'MetaApi',instanceIndex:instance,
  requestId:body.requestId??crypto.randomUUID().replaceAll('-',''),...(body.type==='subscribe'?{sessionId}:{}),timestamps:{clientProcessingStarted:new Date().toISOString()}}]}]);
}
export function decodeStreamEvent(frame:string):{event:string;data:Record<string,any>;index?:number}|null{
 if(!frame.startsWith('42'))return null;
 const [event,payload]=JSON.parse(frame.slice(2));
 let data=payload?.data?.[0]??payload;
 if(typeof data==='string')data=JSON.parse(data);
 if(typeof event!=='string'||!data||typeof data!=='object')return null;
 return {event,data,index:typeof payload?.index==='number'?payload.index:undefined};
}
