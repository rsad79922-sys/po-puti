import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {isolatedServer} from './helpers/server.mjs';
import {mailSink} from './helpers/smtp.mjs';
const mail=await mailSink(),token='test-max-only';
const app=await isolatedServer({...mail.env,MAX_BOT_TOKEN:token});
async function post(path,data,session){
 const res=await fetch(app.base+'/api/'+path,{method:'POST',headers:{'content-type':'application/json',...(session?{authorization:'Bearer '+session}:{})},body:JSON.stringify(data)});
 const value=await res.json();
 assert.equal(res.status,200,value.error);
 return value;
}
try{
 const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:42,first_name:'Иван'})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 params.set('hash',createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
 const account=await post('mini-auth',{provider:'max',initData:params.toString(),action:'create',termsAccepted:true});
 const email='mini@example.test',password='isolated-password';
 const {challengeId}=await post('email-auth/bind/start',{email,password,confirmPassword:password},account.token);
 await post('email-auth/bind/finish',{challengeId,code:await mail.code(0)},account.token);
 assert.equal((await post('login',{email,password})).user.id,account.user.id);
 console.log('PASS: verified email and MAX share a profile');
}finally{await app.stop();await mail.close()}
