import {publicCommunityCity} from '../server/routing.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {roadFixture} from './helpers/road.mjs';

const dir=await mkdtemp(join(tmpdir(),'poputi-publications-')),road=await roadFixture(),posts={telegram:new Map(),vk:new Map()},calls=[],guids=new Map();
let sequence=0,ambiguousTelegram=false,lostVkReply=false,holdVk=null,vkStarted=null;
const fixture=http.createServer(async(req,res)=>{
 const parts=[];for await(const p of req)parts.push(p);const body=req.headers['content-type'].includes('form-urlencoded')?Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString())):JSON.parse(Buffer.concat(parts).toString());
 const method=req.url.split('/').at(-1),platform=req.url.includes('/telegram/')?'telegram':'vk';calls.push({platform,method,body});let result;
 if(method==='sendMessage'||method==='wall.post'){
  const duplicate=platform==='vk'?guids.get(body.guid):null,id=duplicate||++sequence;
  if(!duplicate){posts[platform].set(String(id),{id,owner_id:platform==='vk'?Number(body.owner_id):undefined,from_id:platform==='vk'?Number(body.owner_id):undefined,text:body.text||body.message,buttons:body.reply_markup});if(platform==='vk')guids.set(body.guid,id);}
  if(platform==='vk'&&holdVk){vkStarted?.();await holdVk;}
  if(platform==='telegram'&&ambiguousTelegram){ambiguousTelegram=false;res.writeHead(502);res.end('response lost after publication');return;}
  if(platform==='vk'&&lostVkReply){lostVkReply=false;res.end('response lost after publication');return;}
  result=platform==='telegram'?{message_id:id}:{post_id:id};
 }else if(method==='editMessageText'||method==='wall.edit'){
  const id=String(body.message_id||body.post_id),p=posts[platform].get(id);assert(p,'edits must address an existing post');const text=body.text||body.message;
  if(platform==='telegram'&&p.text===text){res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:false,error_code:400,description:'Bad Request: message is not modified'}));return;}
  p.text=text;p.buttons=body.reply_markup;result=platform==='telegram'?{message_id:Number(id)}:1;
 }else if(method==='wall.getById')result=[posts.vk.get(body.posts.split('_').at(-1))].filter(Boolean);
 else if(method==='wall.get')result={items:[...posts.vk.values()]};
 else throw Error('Unexpected publication method '+method);
 res.setHeader('content-type','application/json');res.end(JSON.stringify(platform==='telegram'?{ok:true,result}:{response:result}));
});
fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
assert.equal(publicCommunityCity('Агидель'),'Агидель');assert.equal(publicCommunityCity('Нефтекамск, ул. PRIVATE_ADDRESS'),'');
const env={...process.env,...road.env,DATA_DIR:dir,HOST:'127.0.0.1',PORT:'0',PUBLIC_ORIGIN:'https://app.example.test',TELEGRAM_BOT_TOKEN:'123456:'+ 'test_token_'.repeat(4),TELEGRAM_PUBLICATION_CHAT_ID:'-100987654',VK_WALL_TOKEN:'fixture-wall-user-token',VK_PUBLICATION_GROUP_ID:'123456',BOT_FIXTURE_ORIGIN:'http://127.0.0.1:'+fixture.address().port,EMAIL_AUTH_ENABLED:'0'};
const child=spawn(process.execPath,['--import','./tests/helpers/bot-network.mjs','server/server.mjs'],{env,stdio:['ignore','pipe','pipe']});let output='',db;
child.stderr.on('data',c=>output+=c);
try{
 const base=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error(output)),10000);child.stdout.on('data',chunk=>{const m=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timeout);resolve(m[0])}});child.once('exit',()=>{clearTimeout(timeout);reject(Error(output))})});
 db=new DatabaseSync(join(dir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 const get=(sql,...p)=>db.prepare(sql).get(...p),all=(sql,...p)=>db.prepare(sql).all(...p),run=(sql,...p)=>db.prepare(sql).run(...p);
 async function api(path,token,data,expected=200){const res=await fetch(base+'/api'+path,{method:data===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(data===undefined?{}:{'content-type':'application/json'})},...(data===undefined?{}:{body:JSON.stringify(data)})});const value=await res.json();assert.equal(res.status,expected,JSON.stringify(value));return value;}
 async function wait(fn){const start=Date.now();while(!fn()){if(Date.now()-start>16000)throw Error('Publication timeout: '+output);await new Promise(r=>setTimeout(r,40));}}
 const register=username=>api('/register','',{username,password:'publication-test-password'}),admin=await register('publication_admin'),driver=await register('publication_driver'),passenger=await register('publication_passenger'),driver2=await register('publication_driver_two');
 run("UPDATE users SET role='admin' WHERE id=?",admin.user.id);run('UPDATE users SET name=?,phone=? WHERE id=?','Водитель','PRIVATE_PHONE',driver.user.id);
 const reason='Изолированное тестирование публикаций';
 for(const [platform,target,url] of [['telegram','-100987654','https://t.me/poputi_fixture_channel'],['vk','-123456','https://vk.com/club123456']]){
  run('UPDATE community_publication_settings SET target=?,public_url=?,enabled_at=? WHERE platform=?',target,url,Date.now(),platform);
  await api('/admin/bots/publications/channel',admin.token,{platform,enabled:true,reason});
 }
 assert.equal(get('SELECT count(*) n FROM bot_route_subscriptions').n,0,'community publishing does not require private route subscriptions');
 const day=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
 const create=who=>api('/rides',who.token,{from:'Нефтекамск',to:'Ижевск',date:day,time:'09:00',seats:3,price:500,car:'Lada Vesta',departureAt:day+'T09:00:00+05:00',estimatedDurationMinutes:120});
 const ride=await create(driver);
 const jobs=()=>all('SELECT * FROM community_publications WHERE ride_id=?',ride.id);
 await wait(()=>jobs().length===2&&jobs().every(p=>p.status==='published'));
 const initial=jobs();assert.equal(posts.telegram.size,1);assert.equal(posts.vk.size,1);
 const tg=initial.find(p=>p.platform==='telegram'),vk=initial.find(p=>p.platform==='vk');
 assert.equal(new URL(posts.telegram.get(tg.post_id).buttons.inline_keyboard[0][0].url).hash,'#/ride/'+ride.id);
 assert(posts.vk.get(vk.post_id).text.includes('/#/ride/')===false); // Query tracking precedes the app fragment.
 assert(posts.vk.get(vk.post_id).text.includes('#/ride/'+ride.id));assert(!posts.vk.get(vk.post_id).text.includes('PRIVATE_PHONE'));
 await api('/admin/bots/publications/enqueue',admin.token,{rideId:env.PUBLIC_ORIGIN+'/#/ride/'+ride.id,reason});
 await api('/admin/bots/publications/enqueue',admin.token,{rideId:ride.id,reason});
 assert.equal(jobs().length,2);assert.equal(posts.telegram.size,1);assert.equal(posts.vk.size,1);
 await api('/admin/bots/publications/channel',passenger.token,{platform:'vk',enabled:false,reason},403);
 const booking=await api('/requests',passenger.token,{rideId:ride.id,seats:2});
 await api('/requests/'+booking.id+'/accept',driver.token,{});
 await wait(()=>jobs().every(p=>p.status==='published'&&p.visibility==='active')&&[...posts.vk.values()].some(p=>p.id===Number(vk.post_id)&&p.text.includes('Свободных мест: 1')));
 assert(posts.telegram.get(tg.post_id).text.includes('Свободных мест: 1'));
 await api('/requests/'+booking.id+'/cancel',passenger.token,{});
 await wait(()=>posts.vk.get(vk.post_id).text.includes('Свободных мест: 3'));
 await api('/rides/'+ride.id+'/cancel',driver.token,{});
 await wait(()=>jobs().every(p=>p.visibility==='cancelled'&&p.status==='published'));
 assert(posts.vk.get(vk.post_id).text.includes('Поездка отменена'));assert(!posts.vk.get(vk.post_id).text.includes('Забронировать место'));
 assert.equal(posts.telegram.get(tg.post_id).buttons.inline_keyboard[0][0].text,'Подробнее о поездке');
 assert.equal(posts.telegram.size,1);assert.equal(posts.vk.size,1,'seat and cancellation changes edit the original publication');
 // A cancellation committed while create is in flight must be reflected after that same post is acknowledged.
 let release;holdVk=new Promise(r=>release=r);const started=new Promise(r=>vkStarted=r),racing=await create(driver);
 await started;await api('/rides/'+racing.id+'/cancel',driver.token,{});release();holdVk=null;vkStarted=null;
 await wait(()=>all('SELECT * FROM community_publications WHERE ride_id=?',racing.id).every(p=>p.visibility==='cancelled'&&p.status==='published'));
 assert.equal(posts.vk.size,2);
 // Privacy removal replaces the existing ads with a generic unavailable notice.
 await api('/account/delete',driver.token,{confirmation:'DELETE_MY_ACCOUNT',password:'publication-test-password'});
 await wait(()=>all('SELECT * FROM community_publications WHERE ride_id IN (?,?)',ride.id,racing.id).every(p=>p.status==='withdrawn'));
 for(const post of [...posts.vk.values(),...posts.telegram.values()]){assert.equal(post.text,'⛔ Объявление недоступно.');assert(!post.text.includes('Нефтекамск'));}
 // Telegram has no create-idempotency key: ambiguous creates are held for reconciliation, never blindly resent.
 ambiguousTelegram=true;lostVkReply=true;const ambiguous=await create(driver2);
 await wait(()=>get("SELECT status FROM community_publications WHERE ride_id=? AND platform='telegram'",ambiguous.id)?.status==='uncertain');
 await wait(()=>get("SELECT status FROM community_publications WHERE ride_id=? AND platform='vk'",ambiguous.id)?.status==='retry');
 const vkJob=get("SELECT * FROM community_publications WHERE ride_id=? AND platform='vk'",ambiguous.id);run('UPDATE community_publications SET next_attempt=0 WHERE id=?',vkJob.id);
 await wait(()=>get('SELECT status FROM community_publications WHERE id=?',vkJob.id).status==='published');
 assert.equal(posts.vk.size,3,'VK retry reuses guid after a lost response');
 const unknown=get("SELECT * FROM community_publications WHERE ride_id=? AND platform='telegram'",ambiguous.id),telegramCount=posts.telegram.size;
 await api('/admin/bots/publications/retry',admin.token,{id:unknown.id,reason},409);
 await api('/admin/bots/publications/enqueue',admin.token,{rideId:ambiguous.id,reason});
 await new Promise(r=>setTimeout(r,1200));assert.equal(posts.telegram.size,telegramCount);
 // VK-only consent, exact owner authorization, and no free-text identifiers in a public advertisement.
 ambiguousTelegram=false;lostVkReply=false;
 const opt=await api('/rides',driver2.token,{from:'Нефтекамск',to:'Ижевск',date:day,time:'09:00',seats:3,price:500,car:'PRIVATE_PLATE',pickup:'PRIVATE_PICKUP',comment:'PRIVATE_COMMENT',vkPublicationAllowed:false,departureAt:day+'T09:00:00+05:00',estimatedDurationMinutes:120});
 const optJob=platform=>get('SELECT * FROM community_publications WHERE ride_id=? AND platform=?',opt.id,platform);
 await wait(()=>optJob('telegram')?.status==='published'&&optJob('vk')?.status==='skipped');
 assert.equal(optJob('vk').post_id,null);
 await api('/rides/'+opt.id+'/vk-publication',passenger.token,{allowed:true},403);
 await api('/rides/'+opt.id+'/vk-publication',driver2.token,{allowed:true});
 await wait(()=>optJob('vk')?.status==='published');
 const vkId=optJob('vk').post_id,tgId=optJob('telegram').post_id;
 assert(posts.telegram.get(tgId).text.includes('PRIVATE_PLATE'));
 assert(posts.vk.get(vkId).text.includes('Нефтекамск → Ижевск'));
 for(const marker of ['PRIVATE_PLATE','PRIVATE_PICKUP','PRIVATE_COMMENT','publication_driver_two'])assert(!posts.vk.get(vkId).text.includes(marker));
 await api('/rides/'+opt.id+'/vk-publication',driver2.token,{allowed:false});
 await wait(()=>optJob('vk')?.status==='withdrawn');
 assert.equal(posts.vk.get(vkId).text,'⛔ Объявление недоступно.');
 assert.equal(optJob('telegram').post_id,tgId);assert(posts.telegram.get(tgId).text.includes('PRIVATE_PLATE'));
 await api('/rides/'+opt.id+'/vk-publication',driver2.token,{allowed:true});
 await wait(()=>optJob('vk')?.status==='published');assert.equal(optJob('vk').post_id,vkId);
 assert.equal(get('SELECT count(*) n FROM users').n,4,'publisher never creates separate app accounts');
 assert.equal(get('PRAGMA integrity_check').integrity_check,'ok');assert.equal(get('PRAGMA foreign_key_check'),undefined);
 assert(!output.includes('[community-publications] failed'),output);
 console.log('PASS: real API creates both community jobs; post readback, ride links, seat updates, cancellation, privacy removal, in-flight revision repair and persistent deduplication including ambiguous creates');
}finally{
 if(db)db.close();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await once(child,'exit')}
 await new Promise(resolve=>fixture.close(resolve));await road.stop();await rm(dir,{recursive:true,force:true});
}
