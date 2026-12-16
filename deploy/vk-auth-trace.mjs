// Temporary Po Puti auth observer; never exports provider bodies or credentials.
const original=globalThis.fetch,until=Number(process.env.POPUTI_VK_AUTH_TRACE_UNTIL||0);let remaining=20;
const methods=new Set(['users.get','apps.get','account.getAppPermissions','groups.getById','wall.get']);
const classify=text=>[['ip_restricted',/ip address|ip.?restricted|ip.?адрес/i],['expired',/expired|ист[её]к/i],['missing_token',/no access_token|access_token.*not passed/i],['revoked',/revoked|revoke/i],['app_restricted',/application.*(?:disabled|blocked|unavailable)/i],['invalid_session',/invalid session/i],['invalid_token',/invalid access_token|invalid token/i],['user_blocked',/user.*(?:blocked|deleted|banned)/i]].find(([,pattern])=>pattern.test(text))?.[0]||'unknown';
globalThis.fetch=async(input,options)=>{
 const response=await original(input,options);
 if(!remaining||Date.now()>until)return response;
 try{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url),method=url.pathname.split('/').at(-1);
  if(url.origin!=='https://api.vk.com'||!methods.has(method))return response;
  const data=await response.clone().json();
  if(Number(data?.error?.error_code)===5){remaining--;const text=typeof data.error.error_msg==='string'?data.error.error_msg:'';console.error('VK_AUTH_TRACE '+JSON.stringify({method,apiCode:5,reason:classify(text),subcode:text.match(/\((\d{1,3})\)/)?.[1]||null}));}
 }catch{}
 return response;
};
