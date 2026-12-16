import assert from 'node:assert/strict';
import {validateVkPublicationToken} from '../server/community-publications-transport.mjs';
const token='vk1.a.'+'private_fixture'.repeat(6),group='244253179';
for(const [message,reason]of [['access_token was given to another IP address 192.0.2.41','ip_restricted'],['access_token has expired','expired'],['Invalid access_token','invalid_token'],['Invalid session','invalid_session'],['Application is disabled','app_restricted'],['Access token revoked','revoked'],['No access_token passed','missing_token'],['User is blocked','user_blocked'],['Unexpected failure','']]){
 let calls=0,error;try{await validateVkPublicationToken(token,group,{fetcher:async()=>{calls++;return new Response(JSON.stringify({error:{error_code:5,error_msg:message+' '+token,request_params:[{key:'access_token',value:token}]}}))}})}catch(e){error=e}
 assert.equal(calls,1,'authorization rejection happens before any administrator-role query');assert.equal(error?.publicationCode,'vk_api_5'+(reason?'_'+reason:''));assert(!String(error).includes(token));assert(!JSON.stringify(error).includes('192.0.2.41'));assert(!JSON.stringify(error).includes(token));
}
let limited=0;await validateVkPublicationToken(token,group,{applicationId:'54885524',fetcher:async(url)=>{
 const method=new URL(url).pathname.split('/').at(-1);if(method==='users.get'&&limited++<2)return new Response(JSON.stringify({error:{error_code:6}}));
 return new Response(JSON.stringify({response:{'users.get':[{id:1234}],'apps.get':{items:[{id:54885524}]},'account.getAppPermissions':8192,'groups.getById':{groups:[{id:Number(group),is_admin:1}]},'wall.get':{items:[]}}[method]}));
}});assert.equal(limited,3,'temporary read-only rate limits recover without another owner grant');
console.log('PASS: VK authorization reasons stay distinct from administrator rejection, credentials/IP/body are redacted, and transient validation rate limits retry safely');
