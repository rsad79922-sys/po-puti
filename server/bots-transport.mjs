import {timingSafeEqual} from 'node:crypto';
import {vkMembershipEnabled,vkGroupProfilesEnabled} from './vk-membership.mjs';
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length>0&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const positive=value=>Number.isSafeInteger(Number(value))&&Number(value)>0;
export function botConfiguration(env=process.env) {
 const origin=env.PUBLIC_ORIGIN||'';
 const telegram=!!(origin&&/^\d+:[\w-]{25,}$/.test(env.TELEGRAM_BOT_TOKEN||'')&&/^[\w-]{32,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET||'')&&/^[A-Za-z0-9_]{5,32}$/.test(env.TELEGRAM_BOT_USERNAME||''));
 const vk=!!(origin&&env.VK_BOT_TOKEN&&positive(env.VK_GROUP_ID)&&env.VK_CALLBACK_SECRET?.length>=32&&env.VK_CONFIRMATION_CODE);
 return {telegram,vk};
}
// Only private chats: Telegram group broadcasts and VK conversation chats are deliberately ignored.
export function decodeBotUpdate(platform,body,headers,env=process.env) {
 if(platform==='telegram') {
  if(!same(headers['x-telegram-bot-api-secret-token'],env.TELEGRAM_WEBHOOK_SECRET))return {error:403};
  if(!Number.isSafeInteger(body.update_id))return {error:400};
  const callback=body.callback_query,m=callback?.message||body.message,from=callback?.from||m?.from;
  if(!m||m.chat?.type!=='private'||!positive(from?.id)||String(m.chat.id)!==String(from.id)||from.is_bot)return {ignore:true};
  return {key:String(body.update_id),externalId:String(from.id),text:String(callback?.data||m.text||'').slice(0,2000),callbackId:callback?.id||'',ref:''};
 }
 if(!same(body.secret,env.VK_CALLBACK_SECRET)||String(body.group_id)!==String(env.VK_GROUP_ID))return {error:403};
 if(body.type==='confirmation')return {confirmation:env.VK_CONFIRMATION_CODE||''};
 if(body.type==='group_join'||body.type==='group_leave'){
  if(!vkMembershipEnabled(env))return {ignore:true};
  // VK's group_join also covers unapproved requests and unsure event RSVPs.
  // Never create a group profile until VK confirms actual membership.
  if(vkGroupProfilesEnabled(env)&&body.type==='group_join'&&!['join','accepted','approved'].includes(body.object?.join_type))return {ignore:true};
  const user=body.object?.user_id,key=body.event_id;
  if(!positive(user)||!/^\d{1,16}$/.test(String(user))||typeof key!=='string'||!/^([\x21-\x7e]{1,150})$/.test(key))return {error:400};
  return {membership:body.type==='group_join'?'join':'leave',key,externalId:String(user)};
 }
 if(body.type!=='message_new')return {ignore:true};
 const m=body.object?.message;
 if(!m||!positive(m.from_id)||String(m.peer_id)!==String(m.from_id)||m.out)return {ignore:true};
 let payload={};try{payload=JSON.parse(m.payload||'{}')}catch{}
 if(!body.event_id)return {error:400};
 return {key:String(body.event_id).slice(0,150),externalId:String(m.from_id),text:String(payload.cmd||m.text||'').slice(0,2000),callbackId:'',ref:String(m.ref||'').slice(0,64)};
}
export function botKeyboard(platform,rows,menu=false) {
 if(platform==='telegram')return menu?{keyboard:rows.map(row=>row.map(b=>({text:b.label}))),resize_keyboard:true}:{inline_keyboard:rows.map(row=>row.map(b=>({text:b.label,...(b.url?{url:b.url}:{callback_data:b.cmd})})))};
 return {inline:!menu,one_time:false,buttons:rows.map(row=>row.map(b=>({action:b.url?{type:'open_link',link:b.url,label:b.label.slice(0,40)}:{type:'text',label:b.label.slice(0,40),payload:JSON.stringify({cmd:b.cmd})},...(b.url?{}:{color:'secondary'})})))};
}
export function botTransport({env=process.env,fetcher=fetch}={}) {
 const configured=botConfiguration(env);
 async function request(url,body,form=false) {
  let response;
  try {response=await fetcher(url,{method:'POST',headers:{'content-type':form?'application/x-www-form-urlencoded':'application/json'},body:form?new URLSearchParams(Object.entries(body).map(([k,v])=>[k,String(v)])):JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(6000)});} catch(error) {
   // A lost response may mean a successful send. Telegram has no idempotency key.
   const safe=['ENOTFOUND','ECONNREFUSED','ENETUNREACH'].includes(error.cause?.code);
   return {ok:false,retry:safe,ambiguous:!safe,code:'network',retryAfter:30};
  }
  let data;try{const raw=await response.text();if(raw.length>1000000)throw Error();data=JSON.parse(raw)}catch{return {ok:false,ambiguous:true,code:'invalid_response'}}
  return {response,data};
 }
 async function send(identity,message,id) {
  const p=identity.platform;if(!configured[p])return {ok:false,code:'not_configured',retry:true,retryAfter:60};
  const keyboard=botKeyboard(p,message.buttons||[],message.menu);
  const result=await request(p==='telegram'?`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`:'https://api.vk.com/method/messages.send',p==='telegram'?{chat_id:identity.external_id,text:message.text.slice(0,4000),reply_markup:keyboard,link_preview_options:{is_disabled:true}}:{access_token:env.VK_BOT_TOKEN,v:env.VK_API_VERSION||'5.199',peer_id:identity.external_id,random_id:id,message:message.text.slice(0,4000),keyboard:JSON.stringify(keyboard),dont_parse_links:1},p==='vk');
  if(!result.response)return p==='vk'&&result.ambiguous?{...result,retry:true}:result;
  const {data,response}=result;
  if(p==='telegram'&&data.ok===true||p==='vk'&&data.response)return {ok:true};
  const code=p==='telegram'?Number(data.error_code||response.status):Number(data.error?.error_code||response.status);
  const blocked=p==='telegram'?[403]:[901,902];
  if(blocked.includes(code))return {ok:false,blocked:true,code:'recipient_unavailable'};
  const throttle=p==='telegram'?code===429:[6,9,29].includes(code);
  const retry=throttle||response.status>=500||[1,10].includes(code);
  if(p==='telegram'&&response.status>=500&&data.ok!==false)return {ok:false,ambiguous:true,code:'unknown_delivery'};
  return {ok:false,retry,throttle,code:'api_'+code,retryAfter:Math.min(86400,Math.max(1,Number(data.parameters?.retry_after)||30))};
 }
 async function acknowledge(identity,callbackId) {
  if(identity.platform!=='telegram'||!callbackId||!configured.telegram)return;
  await request(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`,{callback_query_id:callbackId});
 }
 return {configured,send,acknowledge};
}
