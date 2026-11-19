// Authorized per-source MT5 provisioning. Credentials are read only from local private files.
import {readFile,writeFile,mkdir,rename,chmod} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {deploymentFailure,provisioningRetry} from './metaapi-provisioning.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),privateDir=path.join(root,'.private');
await mkdir(privateDir,{recursive:true,mode:0o700});
await chmod(privateDir,0o700);
async function optionalJson(name){try{return JSON.parse(await readFile(path.join(privateDir,name),'utf8'));}catch(error){if(error.code==='ENOENT')return {};throw error;}}
const source=process.argv.includes('--source')?process.argv[process.argv.indexOf('--source')+1]:'honorpro';
const labels={honorpro:'HonorPro',vantage:'Vantage',top1:'TOP1'};
if(!Object.hasOwn(labels,source))throw Error('Unsupported MT5 source');
const provisionOnly=process.argv.includes('--provision-only');
if(source!=='honorpro'&&!provisionOnly)throw Error('Use --provision-only to add a new broker without changing the deployed monitor configuration');
const label=labels[source];
const suffix='-'+source;
const meta=await optionalJson('metaapi.json'),credentials=await optionalJson(source+'.json');
const token=process.env.METAAPI_TOKEN??meta.token;
if(!token)throw Error('Missing METAAPI_TOKEN. Store {"token":"..."} in .private/metaapi.json or set the environment variable.');
if(/[\r\n\0]/.test(token))throw Error('Invalid token format');
if(!credentials.login||!credentials.server||!credentials.password)throw Error('Missing local MT5 credentials');
const retryFile='metaapi-retry'+suffix+'.json',savedRetry=await optionalJson(retryFile);
if(savedRetry.login===String(credentials.login)&&savedRetry.server===credentials.server&&Date.parse(savedRetry.retryAt)>Date.now()){
 const when=new Date(savedRetry.retryAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 throw Error('MetaApi 尚处于重试等待期，请在 '+when+'（北京时间）后继续；未发送新的校验请求。');
}
const accountName=credentials.name??'Market Monitor - '+label;
if(typeof accountName!=='string'||!accountName.trim()||accountName.length>100||/[\r\n\0]/.test(accountName))throw Error('Invalid MetaApi account name');
const resourceSlots=Number(process.env.METAAPI_RESOURCE_SLOTS??1),quoteStreamingIntervalInSeconds=Number(process.env.METAAPI_QUOTE_INTERVAL??2.5);
if(!Number.isInteger(resourceSlots)||resourceSlots<1||resourceSlots>16)throw Error('Invalid MetaApi resource slot count');
if(!Number.isFinite(quoteStreamingIntervalInSeconds)||quoteStreamingIntervalInSeconds<0||quoteStreamingIntervalInSeconds>60)throw Error('Invalid MetaApi quote interval');
const provisioning='https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai';
async function api(endpoint,body,transactionId){
 const r=await fetch(provisioning+endpoint,{method:body===undefined?'GET':body instanceof FormData?'PUT':'POST',headers:{'auth-token':token,...(body instanceof FormData?{}:{'Content-Type':'application/json'}),...(transactionId?{'transaction-id':transactionId}:{})},...(body!==undefined?{body:body instanceof FormData?body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(transactionId?120000:30000)});
 if([202,429].includes(r.status)){
  const raw=await r.text(),retry=provisioningRetry(r.status,raw);
  await writeFile(path.join(privateDir,retryFile),JSON.stringify({login:String(credentials.login),server:credentials.server,...retry}),{mode:0o600});
  if(r.status===429)await writeFile(path.join(privateDir,'metaapi-error'+suffix+'.json'),raw,{mode:0o600});
  const failure=deploymentFailure(r.status,raw),error=Error(r.status===202?'MetaApi 正在处理该事务；事务 ID 和上游重试时间已保留，请等待后继续。':failure.message);
  error.code=r.status===202?'METAAPI_PENDING':failure.code;throw error;
 }
 if(!r.ok){
  const raw=await r.text();
  await writeFile(path.join(privateDir,'metaapi-error'+suffix+'.json'),raw,{mode:0o600});
  const failure=deploymentFailure(r.status,raw);
  const error=Error(failure.message);error.code=failure.code;throw error;
 }
 const text=await r.text();return text?JSON.parse(text):undefined;
}
const listing=await api('/users/current/accounts');
const accounts=Array.isArray(listing)?listing:listing.items;
if(!Array.isArray(accounts))throw Error('Unexpected MetaApi account list');
const matches=accounts.filter(a=>String(a.login)===String(credentials.login)&&a.server===credentials.server&&(a.platform==='mt5'||a.version===5)&&(!credentials.provisioningProfileId||a.provisioningProfileId===credentials.provisioningProfileId));
const requested=process.env.METAAPI_ACCOUNT_ID;
let account=requested?matches.find(a=>a._id===requested):matches.length===1?matches[0]:null;
if(requested&&!account)throw Error('Requested MetaApi account does not match the authorized MT5 account');
if(matches.length>1&&!requested)throw Error('Multiple matching MetaApi accounts: set accountId in .private/metaapi.json');
if(!account){
 // Cached manual profiles belong to their servers.dat, not to a source label.
 // A new server using auto-detection must not inherit the old server's profile.
 let profile=credentials.serversDatPath?await optionalJson('metaapi-profile'+suffix+'.json'):{};
 if(credentials.serversDatPath){
  const serversDat=await readFile(path.resolve(root,credentials.serversDatPath));
  if(!serversDat.length||serversDat.length>20_000_000)throw Error('Invalid servers.dat size');
  if(!credentials.brokerTimezone||!credentials.brokerDSTSwitchTimezone)throw Error('Set brokerTimezone and brokerDSTSwitchTimezone in the private source configuration');
  for(const zone of [credentials.brokerTimezone,credentials.brokerDSTSwitchTimezone])new Intl.DateTimeFormat('en',{timeZone:zone}).format();
  if(!profile.id){
   profile=await api('/users/current/provisioning-profiles',{name:'Market Monitor - '+label,version:5,brokerTimezone:credentials.brokerTimezone,brokerDSTSwitchTimezone:credentials.brokerDSTSwitchTimezone});
   if(!profile.id)throw Error('MetaApi did not return a provisioning profile ID');
   await writeFile(path.join(privateDir,'metaapi-profile'+suffix+'.json'),JSON.stringify(profile),{mode:0o600});
  }
  const state=await api('/users/current/provisioning-profiles/'+encodeURIComponent(profile.id));
  if(state.status!=='active'){
   const form=new FormData();form.append('file',new Blob([serversDat]),'servers.dat');
   await api('/users/current/provisioning-profiles/'+encodeURIComponent(profile.id)+'/servers.dat',form);
  }
 }
 const provisioningProfileId=credentials.provisioningProfileId??profile.id;
 let transaction=await optionalJson('metaapi-provisioning'+suffix+'.json');
 const previous=await optionalJson('metaapi-error'+suffix+'.json');
 if(transaction.status!=='pending'&&!process.argv.includes('--retry-detection')&&!provisioningProfileId&&(previous.details==='E_SERVER_TIMEZONE'||previous.details?.code==='E_SERVER_TIMEZONE'))throw Error('等待 servers.dat 服务器配置；已停止重复的自动检测请求。');
 if(process.argv.includes('--retry-detection')&&transaction.status!=='pending'||!transaction.id||transaction.profileId!==(provisioningProfileId??null)){transaction={id:randomUUID().replaceAll('-',''),profileId:provisioningProfileId??null};await writeFile(path.join(privateDir,'metaapi-provisioning'+suffix+'.json'),JSON.stringify(transaction),{mode:0o600});}
 let created;try{created=await api('/users/current/accounts',{name:accountName,login:String(credentials.login),password:credentials.password,server:credentials.server,
  platform:'mt5',...(provisioningProfileId?{provisioningProfileId}:{}),type:'cloud-g2',magic:20261028,reliability:'high',resourceSlots,quoteStreamingIntervalInSeconds,
  riskManagementApiEnabled:false,metastatsApiEnabled:false,...(credentials.brokerKeywords?{keywords:credentials.brokerKeywords}:source==='honorpro'?{keywords:['Honor Pro Ltd.']}:{}),tags:['market-monitor',source]},transaction.id);transaction.status='complete';}catch(error){transaction.status=error.code==='METAAPI_PENDING'||['TimeoutError','AbortError','TypeError'].includes(error.name)?'pending':'failed';throw error;}finally{await writeFile(path.join(privateDir,'metaapi-provisioning'+suffix+'.json'),JSON.stringify(transaction),{mode:0o600});}
 if(!created?.id)throw Error('MetaApi did not return an account ID');
 account=await api(`/users/current/accounts/${encodeURIComponent(created.id)}`);
}
if(typeof account._id!=='string'||!/^[a-zA-Z0-9-]+$/.test(account._id))throw Error('MetaApi returned an invalid account ID');
const settings=await api('/users/current/servers/mt-client-api');
if(!account.region||!settings.domain||!/^(?:[a-z0-9-]+\.)*agiliumtrade\.ai$/.test(settings.domain))throw Error('Unexpected MetaApi region or API domain');
const result={accountId:account._id,region:account.region,apiDomain:settings.domain,login:String(credentials.login),server:credentials.server};
await writeFile(path.join(privateDir,'metaapi-account'+suffix+'.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
if(!provisionOnly){
const values=await optionalJson('metaapi-secrets.json');
const registry=JSON.parse(values.METAAPI_ACCOUNTS_JSON??'{}');
delete registry.exness;delete registry.easymarkets;
registry[source]=result;
Object.assign(values,{METAAPI_TOKEN:token,METAAPI_ACCOUNTS_JSON:JSON.stringify(registry)});
for(const key of ['METAAPI_ACCOUNT_ID','METAAPI_REGION','METAAPI_DOMAIN','METAAPI_EXPECTED_LOGIN','METAAPI_EXPECTED_SERVER'])delete values[key];
await writeFile(path.join(privateDir,'metaapi-secrets.json'),JSON.stringify(values,null,2)+'\n',{mode:0o600});
await chmod(path.join(privateDir,'metaapi-secrets.json'),0o600);
const varsPath=path.join(root,'.dev.vars');let existing='';try{existing=await readFile(varsPath,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
const filtered=existing.split('\n').filter(line=>!Object.keys(values).some(key=>new RegExp(`^\\s*${key}\\s*=`).test(line))).join('\n').trimEnd();
await writeFile(varsPath+'.tmp',filtered+'\n'+Object.entries(values).map(([key,value])=>`${key}=${JSON.stringify(value)}`).join('\n')+'\n',{mode:0o600});await rename(varsPath+'.tmp',varsPath);await chmod(varsPath,0o600);
}
console.log('MetaApi '+label+' account matched. '+(provisionOnly?'Private account settings saved.':'Private Worker settings saved.'));
try{
 if(!['DEPLOYED','DEPLOYING'].includes(account.state))await api(`/users/current/accounts/${encodeURIComponent(account._id)}/deploy`,{});
 const deadline=Date.now()+45000;
 while(true){
  account=await api(`/users/current/accounts/${encodeURIComponent(account._id)}`);
  if(account.state==='DEPLOYED'){
   console.log(account.connectionStatus==='CONNECTED'?'MetaApi terminal deployed and connected.':'MetaApi terminal deployed; waiting for broker connection.');
   break;
  }
  if(account.state!=='DEPLOYING')throw Error('MetaApi 托管终端未部署成功，请检查 MetaApi 控制台的余额和部署状态。');
  if(Date.now()>=deadline){console.log('MetaApi deployment is still pending. No live connection has been verified.');process.exitCode=2;break;}
  await new Promise(resolve=>setTimeout(resolve,2500));
 }
}catch(error){console.error(error.message);process.exitCode=1;}
