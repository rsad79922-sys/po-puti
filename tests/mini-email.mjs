import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {isolatedServer} from './helpers/server.mjs';
import {mailSink} from './helpers/smtp.mjs';
const mail=await mailSink(),tokens={telegram:'test-telegram-only',max:'test-max-only'};
const app=await isolatedServer({...mail.env,MAX_BOT_TOKEN:tokens.max,TELEGRAM_BOT_TOKEN:tokens.telegram});
async function post(path,data,session){
 const res=await fetch(app.base+'/api/'+path,{method:'POST',headers:{'content-type':'application/json',...(session?{authorization:'Bearer '+session}:{})},body:JSON.stringify(data)});
 const value=await res.json();
 assert.equal(res.status,200,value.error);
 return value;
}
try{
 let index=0;
 for(const provider of ['telegram','max']){
 const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:42,first_name:'Иван'})});
 const key=createHmac('sha256','WebAppData').update(tokens[provider]).digest();
 params.set('hash',createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
 const account=await post('mini-auth',{provider,initData:params.toString(),action:'create',termsAccepted:true});
 const email=provider+'@example.test',password='isolated-password';
 const {challengeId}=await post('email-auth/bind/start',{email,password,confirmPassword:password},account.token);
 await post('email-auth/bind/finish',{challengeId,code:await mail.code(index++)},account.token);
 assert.equal((await post('login',{email,password})).user.id,account.user.id);
 const reset=await post('email-auth/account-reset/start',{},account.token);
 const next='new-isolated-password';
 await post('email-auth/account-reset/finish',{challengeId:reset.challengeId,code:await mail.code(index++),password:next,confirmPassword:next},account.token);
 assert.equal((await post('login',{email,password:next})).user.id,account.user.id);
 }
 console.log('PASS: Telegram and MAX accounts can bind and recover their own verified email without changing IDs');
}finally{await app.stop();await mail.close()}
