import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';

const secret='synthetic-vk-user-key-only',env={
 VK_MINIAPP_USER_SECRET:secret,
 VK_OAUTH_CLIENT_SECRET:'different-publication-key',
 VK_MINIAPP_USER_AUTH_ENABLED:'true',
 EMAIL_AUTH_ENABLED:'false',MAX_BOT_TOKEN:'synthetic-max-auth-only',
};
function launch(id,overrides={},key=secret){
 const fields=new URLSearchParams({vk_user_id:String(id),vk_app_id:'54885524',
  vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:randomUUID(),...overrides});
 fields.sort();
 fields.set('sign',createHmac('sha256',key).update(fields.toString()).digest('base64url'));
 return {provider:'vk',action:'check',initData:fields.toString()};
}
async function request(app,path,data,token){
 const r=await fetch(app.base+'/api/'+path,{method:data===undefined?'GET':'POST',
  headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
  body:data===undefined?undefined:JSON.stringify(data)});
 return {status:r.status,body:await r.json()};
}
let app=await isolatedServer({...env,VK_MINIAPP_USER_AUTH_ENABLED:''});
try{assert.equal((await request(app,'mini-auth',launch(15))).status,401,'Disabled by default');}
finally{await app.stop()}
app=await isolatedServer({...env,VK_MINIAPP_USER_SECRET:''});
try{assert.equal((await request(app,'mini-auth',launch(15))).status,401,'No fallback OAuth key');}
finally{await app.stop()}
app=await isolatedServer(env);
let db;
try{
 const config=(await request(app,'public-config')).body;
 const termsVersion=config.privacy.policyVersion;
 const post=(data,token)=>request(app,'mini-auth',{vkDisclosureVersion:'vk-user-auth-v1',...data},token);
 const signed=launch(21);
 assert.deepEqual(await post(signed),{status:200,body:{chooseAccount:true}});
 assert.equal((await post({...signed,action:'create'})).status,401);
 assert.equal((await post({...signed,action:'create',termsAccepted:true,termsVersion:'old'})).status,401);
 assert.equal((await post({...signed,action:'create',termsAccepted:true,termsVersion,vkDisclosureVersion:'old'})).status,401);
 assert.equal((await post(launch(22,{vk_app_id:'999'}))).status,401);
 assert.equal((await post(launch(22,{vk_ts:String(Math.floor(Date.now()/1000)-301)}))).status,401);
 assert.equal((await post(launch(22,{vk_ts:String(Math.floor(Date.now()/1000)+31)}))).status,401);
 assert.equal((await post(launch(22,{},env.VK_OAUTH_CLIENT_SECRET))).status,401);
 assert.equal((await post({...signed,initData:signed.initData.replace('vk_user_id=21','vk_user_id=99')})).status,401);
 assert.equal((await post({...signed,initData:signed.initData+'&vk_user_id=21'})).status,401);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='vk'").get().n,0);
 const created=await post({...signed,action:'create',termsAccepted:true,termsVersion});
 assert.equal(created.status,200,JSON.stringify(created.body));
 const user=created.body.user;
 assert.equal(user.role,'user');
 assert.equal(db.prepare("SELECT count(*) n FROM privacy_consents WHERE category='terms' AND user_id=?").get(user.id).n,1);
 assert.equal(db.prepare("SELECT version FROM privacy_consents WHERE category='vk_auth' AND user_id=?").get(user.id).version,'vk-user-auth-v1');
 assert.equal((await post(signed)).status,401,'Replay denied');
 assert.equal((await post(launch(21))).body.user.id,user.id,'Repeat login preserves account');
 const second=launch(22);
 assert.equal((await post({...second,action:'linkCurrent',linkConfirmed:true})).status,401);
 assert.equal((await post({...second,action:'linkCurrent'},created.body.token)).status,401);
 assert.equal((await post({...second,action:'linkCurrent',linkConfirmed:true},created.body.token)).status,401,'One VK identity per account');
 const register=await request(app,'register',{username:'isolated_driver',password:'isolated-password',name:'Driver',termsAccepted:true});
 assert.equal(register.status,200,JSON.stringify(register.body));
 const passwordLink=launch(23);
 assert.equal((await post({...passwordLink,action:'link',login:'isolated_driver',password:'isolated-password'})).status,401,'Password link requires explicit consent');
 assert.equal((await post({...passwordLink,action:'link',linkConfirmed:true,login:'isolated_driver',password:'wrong'})).status,401);
 const linked=await post({...second,action:'linkCurrent',linkConfirmed:true},register.body.token);
 assert.equal(linked.status,200,JSON.stringify(linked.body));
 assert.equal(linked.body.user.id,register.body.user.id);
 assert.equal((await post(launch(22))).body.user.id,register.body.user.id);
 assert.equal((await post({...launch(22),action:'linkCurrent',linkConfirmed:true},created.body.token)).status,401);
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='vk'").get().n,2);
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='max'").get().n,0);
 // A genuine password-less synthetic MAX account can be linked with its
 // authenticated bearer session, but not inferred from a VK account.
 const max=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:randomUUID(),user:JSON.stringify({id:9001,first_name:'MAX account'})});
 max.sort();const maxKey=createHmac('sha256','WebAppData').update(env.MAX_BOT_TOKEN).digest();
 max.set('hash',createHmac('sha256',maxKey).update([...max].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
 const maxAccount=await request(app,'mini-auth',{provider:'max',initData:max.toString(),action:'create',termsAccepted:true});
 assert.equal(maxAccount.status,200);
 const existingMax=await post({...launch(24),action:'linkCurrent',linkConfirmed:true},maxAccount.body.token);
 assert.equal(existingMax.status,200);assert.equal(existingMax.body.user.id,maxAccount.body.user.id);
 db.prepare('UPDATE users SET blocked_at=1 WHERE id=?').run(user.id);
 assert.equal((await post(launch(21))).status,401,'Blocked profile cannot login');
 console.log('PASS: VK mini-auth HTTP gate, signed launch, consent, replay, account binding and separation');
}finally{db?.close();await app.stop()}
