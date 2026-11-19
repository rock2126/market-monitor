import fs from 'node:fs/promises';
const dir=new URL('../.private/',import.meta.url);
const read=async n=>JSON.parse(await fs.readFile(new URL(n+'.json',dir),'utf8'));
const {apiKey}=await read('metarpc');
const source=process.argv[2];
if(!['honorpro','vantage','bybit'].includes(source))throw Error('Select an MT5 source');
const c=await read(source),file=new URL('metarpc-terminal-'+source+'.json',dir);
let terminal;
try{terminal=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
if(terminal&&(String(c.login)!==terminal.login||c.server!==terminal.server))throw Error('Saved terminal belongs to another account');
async function call(path,params={}){
 const u=new URL(path,'https://mt5.mrpc.pro');u.search=new URLSearchParams(params);
 const r=await fetch(u,{headers:{APIKey:apiKey,...(terminal?{id:terminal.id}:{})},redirect:'error',signal:AbortSignal.timeout(140000)});
 const body=await r.json().catch(()=>null);
 if(!r.ok||!body?.data||body.error?.errorCode)throw Error(path+' HTTP '+r.status+' '+String(body?.error?.errorCode??'').replace(/[^a-zA-Z0-9_ -]/g,'').slice(0,80));
 return body.data;
}
if(!terminal){
 const d=await call('/ConnectEx',{user:c.login,password:c.password,mtClusterName:c.server,name:'Market Monitor '+source,timeoutSeconds:120,expiration:0});
 if(!d.terminalInstanceGuid)throw Error('Missing terminal id');
 terminal={id:d.terminalInstanceGuid,login:String(c.login),server:c.server};
 await fs.writeFile(file,JSON.stringify(terminal),{mode:0o600,flag:'wx'});
}
const status=await call('/ConnectionStatus'),identity=await call('/AccountSummary');
if(!status.isConnected||status.server!==c.server||String(identity.accountLogin)!==String(c.login))throw Error('Broker identity mismatch or disconnected');
const list=await call('/SymbolList');
console.log(source,'connected; native symbols:',(list.Symbols??list.symbols).length,'offset',identity.utcTimezoneServerTimeShiftMinutes);
