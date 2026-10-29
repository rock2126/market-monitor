// Return fixed messages only; never echo upstream account details or credentials.
export function deploymentFailure(status,body){
 let message='',details;try{const data=JSON.parse(body);message=typeof data.message==='string'?data.message:'';details=data.details;}catch{}
 if(status===400&&(details==='E_SERVER_TIMEZONE'||details?.code==='E_SERVER_TIMEZONE'))return {code:'METAAPI_SERVER_PROFILE_REQUIRED',message:'MetaApi 无法自动识别服务器配置（E_SERVER_TIMEZONE）；需要带时区和 servers.dat 的 provisioning profile。'};
 if(status===403&&/top\s*up|insufficient\s+(balance|funds)/i.test(message)){
  return {code:'METAAPI_BALANCE_REQUIRED',message:'MetaApi HTTP 403：需要先充值 MetaApi 账户余额，才能部署托管终端。'};
 }
 return {code:'METAAPI_REQUEST_FAILED',message:`MetaApi 请求失败：HTTP ${status}`};
}
