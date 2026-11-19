// Return fixed messages only; never echo upstream account details or credentials.
export function deploymentFailure(status,body){
 let message='',details;try{const data=JSON.parse(body);message=typeof data.message==='string'?data.message:'';details=data.details;}catch{}
 const detailCode=typeof details==='string'?details:details?.code;
 if(status===429&&/validation[\s\S]*rejected too many times/i.test(message))return {code:'METAAPI_VALIDATION_COOLDOWN',message:'MetaApi 暂停了该账号的连接校验；必须等待上游指定的重试时间。'};
 if(status===400&&detailCode==='E_AUTH')return {code:'METAAPI_BROKER_AUTH_FAILED',message:'MetaApi 券商登录验证失败（E_AUTH）；请核对账号、密码和服务器。'};
 if(status===400&&detailCode==='E_SRV_NOT_FOUND')return {code:'METAAPI_SERVER_NOT_FOUND',message:'MetaApi 未找到该 MT5 服务器（E_SRV_NOT_FOUND）。'};
 if(status===400&&detailCode==='E_RESOURCE_SLOTS')return {code:'METAAPI_RESOURCE_SLOTS_REQUIRED',message:'MetaApi 要求更多资源槽（E_RESOURCE_SLOTS）；未自动增加付费资源。'};
 if(status===400&&(details==='E_SERVER_TIMEZONE'||details?.code==='E_SERVER_TIMEZONE'))return {code:'METAAPI_SERVER_PROFILE_REQUIRED',message:'MetaApi 无法自动识别服务器配置（E_SERVER_TIMEZONE）；需要带时区和 servers.dat 的 provisioning profile。'};
 if(status===403&&/top\s*up|insufficient\s+(balance|funds)/i.test(message)){
  return {code:'METAAPI_BALANCE_REQUIRED',message:'MetaApi HTTP 403：需要先充值 MetaApi 账户余额，才能部署托管终端。'};
 }
 return {code:'METAAPI_REQUEST_FAILED',message:`MetaApi 请求失败：HTTP ${status}`};
}

// A 202 is still pending; retrying early or with a new transaction can cause
// repeated broker validation. Persist the upstream retry window without its body.
export function provisioningRetry(status,body,now=Date.now()){
 if(![202,429].includes(status))return undefined;
 let data;try{data=JSON.parse(body);}catch{data={};}
 const cooldown=status===429&&/validation[\s\S]*rejected too many times/i.test(data.message??'');
 const at=typeof data.metadata?.recommendedRetryTime==='string'?Date.parse(data.metadata.recommendedRetryTime):NaN;
 return {kind:status===202?'pending':cooldown?'validation-cooldown':'rate-limit',retryAt:new Date(Number.isFinite(at)&&at>now?at:now+(cooldown?3600000:60000)).toISOString()};
}
