const id=value=>/^\d+$/.test(String(value||''))&&Number(value)>0;
// Only fixed categories may leave the provider boundary. Never return error_msg,
// request_params, tokens, IP addresses or arbitrary provider response text.
function authorizationReason(error){
 const text=typeof error?.error_msg==='string'?error.error_msg.toLowerCase():'';
 return [['ip_restricted',/ip address|ip.?restricted|ip.?адрес/],['expired',/expired|ист[её]к/],['missing_token',/no access_token|access_token.*not passed/],['revoked',/revoked|revoke/],['app_restricted',/application.*(?:disabled|blocked|unavailable)/],['invalid_session',/invalid session/],['invalid_token',/invalid access_token|invalid token/],['user_blocked',/user.*(?:blocked|deleted|banned)/]].find(([,pattern])=>pattern.test(text))?.[0]||null;
}
export function publicationConfiguration(env=process.env){
 let origin='';try{const u=new URL(env.PUBLIC_ORIGIN);if(u.protocol==='https:'&&u.origin===env.PUBLIC_ORIGIN)origin=u.origin;}catch{}
 const telegramTarget=String(env.TELEGRAM_PUBLICATION_CHAT_ID||'');
 const vkGroup=String(env.VK_PUBLICATION_GROUP_ID||env.VK_GROUP_ID||'');
 return {
  telegram:{ready:!!(origin&&/^\d+:[\w-]{25,}$/.test(env.TELEGRAM_BOT_TOKEN||'')&&/^(?:-\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(telegramTarget)),target:telegramTarget},
  vk:{ready:!!(origin&&(env.VK_WALL_TOKEN||/^\d{1,20}$/.test(env.VK_OAUTH_CLIENT_ID||''))&&/^\d{1,15}$/.test(vkGroup)&&Number(vkGroup)>0),target:'-'+vkGroup},
 };
}
export function communityPublicationTransport({env=process.env,fetcher=fetch,getVkToken,onVkAuthFailure}={}){
 async function request(platform,method,body){
  let vkToken=env.VK_WALL_TOKEN;
  if(platform==='vk'&&getVkToken)try{vkToken=await getVkToken();if(!vkToken)throw Error();}catch{return {ok:false,code:'vk_authorization_required',retry:true,ambiguous:false,retryAfter:300};}
  let response;
  try{
   response=await fetcher(platform==='telegram'?'https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/'+method:'https://api.vk.com/method/'+method,{method:'POST',headers:{'content-type':platform==='telegram'?'application/json':'application/x-www-form-urlencoded'},body:platform==='telegram'?JSON.stringify(body):new URLSearchParams(Object.entries({v:env.VK_API_VERSION||'5.199',access_token:vkToken,...body}).map(([k,v])=>[k,String(v)])),redirect:'error',signal:AbortSignal.timeout(6000)});
  }catch(error){const causes=error?.cause?.errors||[error?.cause],safe=causes.length>0&&causes.every(c=>['ENOTFOUND','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT'].includes(c?.code)||c?.code==='ETIMEDOUT'&&c.syscall==='connect');return {ok:false,code:'network',retry:true,ambiguous:!safe,retryAfter:30};}
  let data;try{const raw=await response.text();if(raw.length>2000000)throw Error();data=JSON.parse(raw)}catch{return {ok:false,code:'invalid_response',retry:true,ambiguous:true,retryAfter:30};}
  if(platform==='telegram'&&data.ok===true||platform==='vk'&&!data.error&&Object.hasOwn(data,'response'))return {ok:true,value:platform==='telegram'?data.result:data.response};
  if(platform==='telegram'&&method==='editMessageText'&&data.error_code===400&&String(data.description).toLowerCase().includes('message is not modified'))return {ok:true,unchanged:true};
  const code=Number(platform==='telegram'?data.error_code||response.status:data.error?.error_code||response.status);
  if(platform==='vk'&&getVkToken&&[5,7,15,27,1051].includes(code)){let stopped=false;try{stopped=await onVkAuthFailure?.(vkToken,code)===true;}catch{}if(code===5||stopped)return {ok:false,code:'vk_authorization_required',retry:true,ambiguous:false,retryAfter:60};}
  return {ok:false,code:Number.isInteger(code)?'api_'+code:'provider_rejected',...(platform==='vk'&&code===5?{authorizationReason:authorizationReason(data.error)}:{}),retry:response.status>=500||[1,6,9,10,29,429].includes(code),throttle:platform==='telegram'?code===429:[6,9,29].includes(code),ambiguous:response.status>=500,retryAfter:Math.min(86400,Math.max(1,Number(data.parameters?.retry_after)||30))};
 }
 function tgPayload(job,snapshot){return {chat_id:job.target,text:snapshot.text,reply_markup:{inline_keyboard:snapshot.buttons},link_preview_options:{is_disabled:true}};}
 async function create(job,snapshot){
  const result=await request(job.platform,job.platform==='telegram'?'sendMessage':'wall.post',job.platform==='telegram'?tgPayload(job,snapshot):{owner_id:job.target,from_group:1,message:snapshot.text,guid:job.id});
  if(!result.ok)return result;
  const postId=job.platform==='telegram'?result.value?.message_id:result.value?.post_id;
  if(!id(postId))return {ok:false,code:'missing_post_id',retry:true,ambiguous:true,retryAfter:30};
  return {ok:true,postId:String(postId)};
 }
 async function edit(job,snapshot){
  return request(job.platform,job.platform==='telegram'?'editMessageText':'wall.edit',job.platform==='telegram'?{...tgPayload(job,snapshot),message_id:Number(job.post_id)}:{owner_id:job.target,post_id:job.post_id,message:snapshot.text,attachments:''});
 }
 async function verify(job,snapshot){
  if(job.platform==='telegram')return edit(job,snapshot); // An unchanged-text acknowledgement proves the same live message exists.
  const result=await request('vk','wall.getById',{posts:job.target+'_'+job.post_id});if(!result.ok)return result;
  const posts=Array.isArray(result.value)?result.value:result.value?.items||[],post=posts.find(p=>String(p.id)===String(job.post_id)&&String(p.owner_id)===job.target);
  if(!post||post.is_deleted)return {ok:false,code:'post_missing',retry:false};
  if(String(post.text||'').replace(/\r\n/g,'\n').trim()!==snapshot.text.trim())return {ok:false,code:'readback_mismatch',retry:true,retryAfter:10};
  return {ok:true};
 }
 async function reconcile(job,snapshot){
  if(job.platform!=='vk')return {ok:false,code:'manual_reconciliation_required',retry:false};
  const result=await request('vk','wall.get',{owner_id:job.target,filter:'owner',count:100});if(!result.ok)return result;
  const posts=(result.value?.items||[]).filter(p=>!p.is_deleted&&String(p.owner_id)===job.target&&String(p.from_id)===job.target&&String(p.text||'').includes(snapshot.referenceUrl));
  if(posts.length===1&&id(posts[0].id))return {ok:true,postId:String(posts[0].id)};
  return {ok:false,code:posts.length>1?'multiple_remote_matches':'post_not_found',retry:false};
 }
 return {create,edit,verify,reconcile,inspect:request};
}
export async function validateVkPublicationToken(token,groupId,{fetcher=fetch,applicationId,verifyPostId}={}){
 const transport=communityPublicationTransport({env:{VK_WALL_TOKEN:token},fetcher});
 const fail=code=>Object.assign(Error('VK authorization failed; credentials redacted'),{publicationCode:code});
 async function inspect(method,body={}){let r;for(let attempt=0;attempt<3;attempt++){r=await transport.inspect('vk',method,body);if(r.ok)return r.value;if(r.code!=='api_6'||attempt===2)break;await new Promise(resolve=>setTimeout(resolve,1000));}throw fail('vk_'+r.code+(r.authorizationReason?'_'+r.authorizationReason:''));}
 let users;try{users=await inspect('users.get')}catch(error){if(error.publicationCode==='vk_api_27')throw fail('vk_wall_requires_user_authorization');throw error;}
 if(!Array.isArray(users)||!users[0]?.id)throw fail('vk_wall_user_identity_invalid');
 if(applicationId){const apps=await inspect('apps.get'),items=Array.isArray(apps)?apps:apps?.items||[];if(!items.some(app=>String(app.id)===String(applicationId))||verifyPostId!==undefined&&(items.length!==1||String(items[0].id)!==String(applicationId)))throw fail('vk_application_identity_invalid');}
 const permissions=await inspect('account.getAppPermissions');if(!Number.isSafeInteger(permissions)||(permissions&8192)!==8192)throw fail('vk_wall_scope_required');
 const response=await inspect('groups.getById',{group_id:groupId,fields:'can_post'}),groups=Array.isArray(response)?response:response?.groups||[];
 if(!groups.some(g=>String(g.id)===groupId&&g.is_admin))throw fail('vk_community_admin_rights_required');
 await inspect('wall.get',{owner_id:'-'+groupId,filter:'owner',count:1});
 if(verifyPostId!==undefined){
  if(!applicationId||!id(verifyPostId))throw fail('vk_candidate_post_invalid');
  const response=await inspect('wall.getById',{posts:'-'+groupId+'_'+verifyPostId}),posts=Array.isArray(response)?response:response?.items||[];
  if(!posts.some(post=>String(post.id)===String(verifyPostId)&&String(post.owner_id)==='-'+groupId&&!post.is_deleted))throw fail('vk_candidate_post_readback_missing');
 }
 return true;
}
