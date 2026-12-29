import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
import {migrateVkMembership,VK_MEMBERSHIP_RETENTION_DAYS} from '../server/vk-membership.mjs';
const secret='synthetic-vk-profile-signing-key',cb='synthetic-group-callback-secret-'.repeat(2);
const env={PUBLIC_ORIGIN:'https://app.example.test',VK_GROUP_ID:'123456',VK_CALLBACK_SECRET:cb,VK_CONFIRMATION_CODE:'fixture-confirmation',VK_BOT_TOKEN:'fixture-token',VK_MEMBERSHIP_ENABLED:'1',VK_MEMBERSHIP_HMAC_KEY:'synthetic-membership-key-'.repeat(3),VK_GROUP_PROFILE_AUTO_ENABLED:'1',VK_MINIAPP_USER_SECRET:secret,VK_MINIAPP_USER_AUTH_ENABLED:'true',EMAIL_AUTH_ENABLED:'false'};
const app=await isolatedServer(env);let db;
function signed(id,action='check',data={}){
 const fields=new URLSearchParams({vk_user_id:String(id),vk_app_id:'54885524',vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:randomUUID()});fields.sort();fields.set('sign',createHmac('sha256',secret).update(fields.toString()).digest('base64url'));
 return {provider:'vk',action,initData:fields.toString(),vkDisclosureVersion:'vk-user-auth-v2',...data};
}
async function api(path,data,token){
 const r=await fetch(app.base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,body:await r.json()};
}
async function event(id,kind='join',key=randomUUID(),override={},expected=200){
 const r=await fetch(app.base+'/api/bots/webhook/vk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'group_'+kind,group_id:123456,secret:cb,event_id:key,object:{user_id:id,...(kind==='join'?{join_type:'join'}:{})},...override})});
 assert.equal(r.status,expected);if(expected===200)assert.equal(await r.text(),'ok');
}
try{
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');db.exec('PRAGMA busy_timeout=5000');
 const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
 const termsVersion=(await api('public-config')).body.privacy.policyVersion;
 const before=count('users'),beforeBots=count('bot_identities'),beforeConsent=count('privacy_consents');
 const memberKey=id=>createHmac('sha256',env.VK_MEMBERSHIP_HMAC_KEY).update(JSON.stringify(['po-puti:vk-membership:v1','123456','member',String(id)])).digest('hex');
 const profile=id=>db.prepare('SELECT * FROM vk_group_profiles WHERE group_id=? AND member_key=?').get('123456',memberKey(id));
 await event(50001,'join','j-invalid',{secret:'wrong'},403);assert.equal(count('vk_group_profiles'),0);
 await event(50002,'leave','l-alone');assert.equal(count('vk_group_profiles'),0);
 await event(50002,'join','request-only',{object:{user_id:50002,join_type:'request'}});assert.equal(count('vk_group_profiles'),0);
 await event(50002,'join','unsure-only',{object:{user_id:50002,join_type:'unsure'}});assert.equal(count('vk_group_profiles'),0);
 await event(50001,'join','j1');
 const reserved=profile(50001);assert.match(reserved.profile_id,/^[0-9a-f-]{36}$/);assert.equal(reserved.activated_at,null);assert.equal(count('users'),before);assert.equal(count('mini_accounts'),0);assert.equal(count('privacy_consents'),beforeConsent);
 await event(50001,'join','j1');await event(50001,'join','j2');assert.equal(profile(50001).profile_id,reserved.profile_id);assert.equal(count('vk_group_profiles'),1);
 await event(50001,'leave','l1');assert.equal(profile(50001).profile_id,reserved.profile_id);
 await event(50001,'join','j3');assert.equal(profile(50001).profile_id,reserved.profile_id);
 const check=await api('mini-auth',signed(50001));assert.deepEqual(check,{status:200,body:{chooseAccount:true,groupProfile:true}});
 assert.equal((await api('mini-auth',signed(50001,'create',{termsAccepted:false,termsVersion}))).status,401);
 assert.equal((await api('mini-auth',signed(50001,'create',{termsAccepted:true,termsVersion,vkDisclosureVersion:'vk-user-auth-v1'}))).status,401);
 assert.equal(count('users'),before);
 const create=await api('mini-auth',signed(50001,'create',{termsAccepted:true,termsVersion}));assert.equal(create.status,200,JSON.stringify(create.body));assert.equal(create.body.user.id,reserved.profile_id);
 assert.equal(profile(50001).profile_id,reserved.profile_id);assert(profile(50001).activated_at);
 assert.equal(count('users'),before+1);
 assert.equal((await api('mini-auth',signed(50001))).body.user.id,reserved.profile_id);
 await event(50001,'leave','l2');assert.equal((await api('mini-auth',signed(50001))).body.user.id,reserved.profile_id);
 // A pre-existing signed VK account joins later, no additional user.
 const known=await api('mini-auth',signed(50003,'create',{termsAccepted:true,termsVersion}));assert.equal(known.status,200);await event(50003,'join','j4');assert.equal(profile(50003).profile_id,known.body.user.id);
 // A member links to an existing account after explicit password proof.
 const existing=await api('register',{username:'existing_fixture',password:'isolated-password',termsAccepted:true});assert.equal(existing.status,200);
 await event(50004,'join','j5');const original=profile(50004).profile_id;
 const link=await api('mini-auth',signed(50004,'link',{linkConfirmed:true,login:'existing_fixture',password:'isolated-password'}));assert.equal(link.status,200);assert.equal(link.body.user.id,existing.body.user.id);assert.notEqual(original,profile(50004).profile_id);assert.equal(profile(50004).profile_id,existing.body.user.id);
 assert.equal(count('users'),before+3);assert.equal(count('bot_identities'),beforeBots);assert.equal(count('bot_outbox'),0);
 const admin=await api('register',{username:'fixture_admin',password:'isolated-password'});db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.body.user.id);
 const summary=await api('admin/bots/vk-membership',undefined,admin.body.token);assert.equal(summary.status,200);assert.equal(summary.body.profilesCreated,3);assert.equal(summary.body.profilesActivated,3);assert.equal(summary.body.profilesAwaitingActivation,0);
 assert(!JSON.stringify(summary.body).includes(reserved.profile_id));assert(!JSON.stringify(summary.body).includes(memberKey(50001)));
 console.log('PASS: real isolated HTTP group callback creates a unique database profile immediately, no account/consent until signed activation, same ID, no duplicates, leave/rejoin and explicit linking.');
}finally{db?.close();await app.stop()}
const m=new DatabaseSync(':memory:');
try{
 m.exec('CREATE TABLE account_deletions(user_id TEXT)');
 migrateVkMembership(m);m.prepare('INSERT INTO vk_membership_members VALUES(?,?,?,?)').run('1','key',1,1);
 m.prepare('INSERT INTO vk_group_profiles VALUES(?,?,?,?,?,?)').run('1','key','uuid',1,1,1);
 m.prepare('INSERT INTO account_deletions VALUES(?)').run('uuid');
 assert.equal(m.prepare('SELECT count(*) n FROM vk_group_profiles').get().n,0);
 assert.equal(m.prepare('SELECT count(*) n FROM vk_membership_members').get().n,0);
 assert.equal(VK_MEMBERSHIP_RETENTION_DAYS,90);
}finally{m.close()}
