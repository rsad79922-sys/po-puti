import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';

const MAX='synthetic-max-admin',TG='synthetic-telegram-admin';
const app=await isolatedServer({MAX_BOT_TOKEN:MAX,TELEGRAM_BOT_TOKEN:TG,BONUS_PHONE_HMAC_KEY:'synthetic-admin-secret-'.repeat(4)});
let db,seq=0;
try {
 async function call(path,session=null,data=null,expected=200) {
  const r=await fetch(app.base+'/api/'+path,{method:data?'POST':'GET',headers:{...(data?{'content-type':'application/json'}:{}),...(session?{authorization:'Bearer '+session}:{})},body:data?JSON.stringify(data):undefined});
  const body=await r.json();assert.equal(r.status,expected,body.error);return body;
 }
 function signed(provider,id,name,action='create'){
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:String(++seq),user:JSON.stringify({id,first_name:name})});
  p.sort();const key=createHmac('sha256','WebAppData').update(provider==='max'?MAX:TG).digest();
  p.set('hash',createHmac('sha256',key).update([...p].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
  return {provider,initData:p.toString(),action,termsAccepted:true};
 }
 const admin=await call('register',null,{username:'max_admin_test',password:'isolated-password'});
 const web=await call('register',null,{username:'web_user_test',password:'isolated-password'});
 const one=await call('mini-auth',null,signed('max',731000001,'Первый MAX'));
 const two=await call('mini-auth',null,{...signed('max',731000002,'Второй MAX','link'),login:'web_user_test',password:'isolated-password'});
 assert.equal(two.user.id,web.user.id,'link preserves existing account');
 const tg=await call('mini-auth',null,signed('telegram',731000003,'Только Telegram'));
 assert.equal((await call('mini-auth',null,signed('max',731000001,'Первый MAX','check'))).user.id,one.user.id);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.user.id);
 await call('admin/bots/max-accounts',null,null,401);
 await call('admin/bots/max-accounts',one.token,null,403);
 await call('admin/bots/max-accounts',tg.token,null,403);
 const members=await call('admin/bonus',admin.token);
 assert.equal(members.participantCount,2);
 assert.deepEqual(members.participants.map(x=>x.user_id).sort(),[one.user.id,two.user.id].sort());
 assert.equal((await call('bonus',one.token)).participant,true);
 assert.equal((await call('bonus',tg.token)).participant,false);
 const path='admin/bots/max-accounts';
 const first=await call(path,admin.token);
 assert.equal(first.total,2);assert.equal(first.active,2);assert.equal(first.verified,0);
 assert.deepEqual(new Set(first.items.map(x=>x.id)),new Set([one.user.id,two.user.id]));
 assert(!JSON.stringify(first).includes('73100000'),'external MAX identifiers must not leak');
 assert.equal(first.items.filter(x=>x.phoneVerified).length,0);
 const authDate=String(Math.floor(Date.now()/1000)),phone='79990000001';
 const hash=createHmac('sha256',MAX).update('authDate='+authDate+'\nphone='+phone+'\nuserId=731000001').digest('hex');
 await call('bonus/phone',one.token,{consent:true,phone:'+'+phone,authDate,hash});
 db.prepare('UPDATE users SET blocked_at=? WHERE id=?').run(Date.now(),two.user.id);
 const second=await call(path,admin.token);
 assert.equal(second.total,2);assert.equal(second.active,1);assert.equal(second.verified,1);
 assert.equal(second.items.find(x=>x.id===one.user.id).phoneVerified,true);
 assert.equal(second.items.find(x=>x.id===two.user.id).phoneVerified,false);
 assert(!JSON.stringify(second).includes(phone));assert(!JSON.stringify(second).includes('phone_key'));
 assert.equal((await call(path+'?page=2',admin.token)).items.length,0);
 await call(path+'?page=0',admin.token,null,400);
 await call(path,admin.token,{},405);
 const oldStats=await call('admin/bots/summary',admin.token);
 assert.equal(oldStats.subscriptions,0);assert(oldStats.channels.every(c=>['telegram','vk'].includes(c.platform)));
 console.log('MAX_ADMIN_OK: two linked profiles, existing account linkage, MAX phone proof, blocked status, pagination, role protection, no external IDs or sensitive phone data, legacy subscriptions unchanged');
} finally {db?.close();await app.stop()}
