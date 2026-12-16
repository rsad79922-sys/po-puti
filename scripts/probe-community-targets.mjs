// Read-only discovery. Do not acknowledge updates, alter webhook/filter settings,
// print private chat identifiers, messages, credentials or provider error bodies.
const token=process.env.TELEGRAM_TOKEN||'';
if(!/^\d+:[\w-]{25,}$/.test(token)){console.log('COMMUNITY_TELEGRAM_DISCOVERY',JSON.stringify({tokenAvailable:false}));process.exit(0)}
const call=async(method,body={})=>{
 try{
  const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
  const data=await response.json();
  return data?.ok===true?{ok:true,result:data.result}:{ok:false,code:Number.isInteger(data?.error_code)?data.error_code:null};
 }catch{return {ok:false,networkOrResponseError:true}}
};
const identity=await call('getMe'),webhook=await call('getWebhookInfo');
if(!identity.ok||!webhook.ok){console.log('COMMUNITY_TELEGRAM_DISCOVERY',JSON.stringify({identityOk:identity.ok,webhookCheckOk:webhook.ok}));process.exit(0)}
if(webhook.result.url){console.log('COMMUNITY_TELEGRAM_DISCOVERY',JSON.stringify({webhookConfigured:true,historyReadSkipped:true}));process.exit(0)}
// No offset: updates are not confirmed. No allowed_updates: the subscription filter is unchanged.
const updates=await call('getUpdates',{limit:100,timeout:0});
if(!updates.ok){console.log('COMMUNITY_TELEGRAM_DISCOVERY',JSON.stringify({webhookConfigured:false,updatesReadOk:false,apiCode:updates.code||null}));process.exit(0)}
const chats=new Map();
for(const update of updates.result||[])for(const event of [update.my_chat_member,update.channel_post,update.edited_channel_post,update.message,update.edited_message]){
 const chat=event?.chat;if(!chat||!['channel','supergroup','group'].includes(chat.type))continue;
 chats.set(chat.id,{id:chat.id,type:chat.type,username:/^[A-Za-z0-9_]{5,32}$/.test(chat.username||'')?chat.username:null});
}
const publicTargets=[];let privateCommunityCandidates=0;
for(const chat of chats.values()){
 if(!chat.username){privateCommunityCandidates++;continue}
 const member=await call('getChatMember',{chat_id:chat.id,user_id:identity.result.id});
 const administrator=member.ok&&['creator','administrator'].includes(member.result.status),channel=chat.type==='channel';
 publicTargets.push({url:'https://t.me/'+chat.username,type:chat.type,role:member.ok?member.result.status:null,canPublish:administrator&&(!channel||member.result.status==='creator'||member.result.can_post_messages===true),canEditOwnMessages:administrator&&(!channel||member.result.status==='creator'||member.result.can_edit_messages===true),channelPermissions:channel&&member.ok?{post:member.result.can_post_messages===true,edit:member.result.can_edit_messages===true}:null});
}
console.log('COMMUNITY_TELEGRAM_DISCOVERY',JSON.stringify({webhookConfigured:false,updatesReadOk:true,publicTargets,privateCommunityCandidates,limitedToUnacknowledgedRecentUpdates:true}));
