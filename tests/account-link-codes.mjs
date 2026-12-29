import assert from 'node:assert/strict';
import {createHmac,randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
const vkKey='synthetic-vk-signing-key',maxKey='synthetic-max-signing-key',cb='synthetic-callback-secret-'.repeat(2);
const env={ACCOUNT_LINK_CODES_ENABLED:'true',PUBLIC_ORIGIN:'https://app.example.test',VK_MINIAPP_USER_AUTH_ENABLED:'true',VK_MINIAPP_USER_SECRET:vkKey,MAX_BOT_TOKEN:maxKey,EMAIL_AUTH_ENABLED:'false',VK_GROUP_ID:'123456',VK_CALLBACK_SECRET:cb,VK_CONFIRMATION_CODE:'fixture-confirmation',VK_BOT_TOKEN:'fixture-token',VK_MEMBERSHIP_ENABLED:'1',VK_MEMBERSHIP_HMAC_KEY:'synthetic-membership-key-'.repeat(3),VK_GROUP_PROFILE_AUTO_ENABLED:'1'};
const app=await isolatedServer(env);let db;
function signed(provider,id,action='check',data={}){
 const fields=provider==='vk'?new URLSearchParams({vk_user_id:String(id),vk_app_id:'54885524',vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:randomUUID()}):new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:randomUUID(),user:JSON.stringify({id,first_name:'Fixture'})});
 fields.sort();
 if(provider==='vk')fields.set('sign',createHmac('sha256',vkKey).update(fields.toString()).digest('base64url'));
 else{const key=createHmac('sha256','WebAppData').update(maxKey).digest();fields.set('hash',createHmac('sha256',key).update([...fields].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));}
 return {provider,action,initData:fields.toString(),...(provider==='vk'?{vkDisclosureVersion:'vk-user-auth-v2'}:{}),...data};
}
async function api(path,data,token){
 const r=await fetch(app.base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()};
}
const issue=(token,target)=>api('account-links/code',{target,confirmed:true},token);
const redeem=(provider,id,code,extra={})=>api('mini-auth',signed(provider,id,'linkCode',{linkCode:code,linkConfirmed:true,...extra}));
try{
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');db.exec('PRAGMA busy_timeout=5000');
 const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
 const termsVersion=(await api('public-config')).body.privacy.policyVersion;
 assert.equal((await api('email-auth/config')).body.accountLinkCodes,true);
 assert.equal((await issue(null,'max')).status,401);
 const source=await api('mini-auth',signed('vk',501,'create',{termsAccepted:true,termsVersion}));assert.equal(source.status,200);const id=source.body.user.id,token=source.body.token;
 assert.deepEqual((await api('mini-auth',signed('max',601))).body,{chooseAccount:true,accountLinkCodes:true});
 assert.equal((await api('account-links/code',{target:'max',confirmed:false},token)).status,400);
 const one=await issue(token,'max');assert.equal(one.status,200,JSON.stringify(one.body));const code=one.body.code;assert.match(code,/^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);
 assert.equal(count('account_link_codes'),1);assert(!JSON.stringify(db.prepare('SELECT * FROM account_link_codes').get()).includes(code.replaceAll('-','')));
 assert.equal((await redeem('vk',502,code)).status,401,'wrong provider');
 assert.equal((await redeem('max',601,code,{linkConfirmed:false})).status,401);
 const invalid=signed('max',601,'linkCode',{linkCode:code,linkConfirmed:true});invalid.initData=invalid.initData.replace('601','602');assert.equal((await api('mini-auth',invalid)).status,401);
 assert.equal(count('account_link_codes'),1);
 const linked=await redeem('max',601,code);assert.equal(linked.status,200,JSON.stringify(linked.body));assert.equal(linked.body.user.id,id);assert.equal(count('users'),1);assert.equal(count('account_link_codes'),0);
 assert.equal((await redeem('max',602,code)).status,401,'code single-use');assert.equal((await api('mini-auth',signed('max',601))).body.user.id,id);
 assert.equal((await issue(token,'max')).status,409,'same provider already bound');
 // Source session revocation invalidates code; existing separate destination not silently merged.
 const owner=await api('register',{username:'email_source_fixture',password:'isolated-password',termsAccepted:true});assert.equal(owner.status,200);
 const existing=await api('mini-auth',signed('max',700,'create',{termsAccepted:true}));assert.equal(existing.status,200);
 const conflict=await issue(owner.body.token,'max');assert.equal(conflict.status,200);
 assert.equal((await redeem('max',700,conflict.body.code)).status,409);assert.equal(count('account_link_codes'),1);assert.equal((await api('mini-auth',signed('max',700))).body.user.id,existing.body.user.id);
 const proper=await redeem('max',701,conflict.body.code);assert.equal(proper.status,200);assert.equal(proper.body.user.id,owner.body.user.id);
 const vkCode=await issue(proper.body.token,'vk');assert.equal(vkCode.status,200);
 const hook=await fetch(app.base+'/api/bots/webhook/vk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'group_join',group_id:123456,secret:cb,event_id:randomUUID(),object:{user_id:800,join_type:'join'}})});assert.equal(hook.status,200);
 const pending=db.prepare('SELECT * FROM vk_group_profiles').get();assert(pending&&!pending.activated_at);
 const viaVK=await redeem('vk',800,vkCode.body.code);assert.equal(viaVK.status,200);assert.equal(viaVK.body.user.id,owner.body.user.id);
 assert.equal(db.prepare('SELECT profile_id FROM vk_group_profiles').get().profile_id,owner.body.user.id);
 assert.equal(count('users'),3);
 const doomed=await issue(existing.body.token,'vk');assert.equal(doomed.status,200);
 db.prepare('UPDATE account_link_codes SET expires_at=0').run();
 assert.equal((await redeem('vk',901,doomed.body.code)).status,401);
 const deleted=await issue(existing.body.token,'vk');assert.equal(deleted.status,200);
 assert.equal((await api('logout',{},existing.body.token)).status,200);
 assert.equal((await redeem('vk',902,deleted.body.code)).status,401);
 assert.equal(count('users'),3);
 console.log('PASS: VK/MAX cross-provider linking via one-time target-bound code, no duplicate, actual provisional VK profile reused/linked, expiry, logout and signed identity checks.');
}finally{db?.close();await app.stop()}
