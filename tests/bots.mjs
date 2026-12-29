import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {roadFixture} from './helpers/road.mjs';
import {botHash} from '../server/bots.mjs';

const captured=[],dir=await mkdtemp(join(tmpdir(),'poputi-bots-')),road=await roadFixture();
const fixture=http.createServer(async(req,res)=>{const parts=[];for await(const part of req)parts.push(part);captured.push({path:req.url,body:req.headers['content-type'].includes('form-urlencoded')?Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString())):JSON.parse(Buffer.concat(parts))});res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url.startsWith('/vk')?{response:123}:{ok:true,result:{message_id:123}}));});
fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
const env={...process.env,...road.env,DATA_DIR:dir,HOST:'127.0.0.1',PORT:'0',PUBLIC_ORIGIN:'https://app.example.test',TELEGRAM_BOT_TOKEN:'123456:'+ 'test_token_'.repeat(4),TELEGRAM_WEBHOOK_SECRET:'test_webhook_secret_'.repeat(3),TELEGRAM_BOT_USERNAME:'poputi_fixture_bot',VK_BOT_TOKEN:'fixture-token',VK_GROUP_ID:'123456',VK_CALLBACK_SECRET:'fixture_vk_secret_'.repeat(3),VK_CONFIRMATION_CODE:'fixture-confirmation',VK_MEMBERSHIP_ENABLED:'1',VK_MEMBERSHIP_HMAC_KEY:'synthetic-test-key-'.repeat(3),BOT_FIXTURE_ORIGIN:'http://127.0.0.1:'+fixture.address().port,EMAIL_AUTH_ENABLED:'0'};
const child=spawn(process.execPath,['--import','./tests/helpers/bot-network.mjs','server/server.mjs'],{env,stdio:['ignore','pipe','pipe']});
let output='';child.stderr.on('data',c=>output+=c);
let db;
try{
 const base=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(output)),10000);child.stdout.on('data',chunk=>{const m=String(chunk).match(/http:\/\/127.0.0.1:\d+/);if(m){clearTimeout(timer);resolve(m[0])}});child.once('exit',()=>{clearTimeout(timer);reject(Error(output))})});
 db=new DatabaseSync(join(dir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 const query=(sql,...p)=>db.prepare(sql).get(...p),rows=(sql,...p)=>db.prepare(sql).all(...p);
 async function api(path,token,data,expected=200){const res=await fetch(base+'/api'+path,{method:data===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(data!==undefined?{'content-type':'application/json'}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});const body=await res.json();assert.equal(res.status,expected,JSON.stringify(body));return body;}
 const register=async username=>api('/register','',{username,password:'bot-test-password'});
 const admin=await register('bot_admin'),driver=await register('bot_driver'),p1=await register('bot_passenger_one'),p2=await register('bot_passenger_two');
 db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.user.id);
 // Run through real HTTP callbacks, while the message bot remains disabled.
 const beforeUsers=query('SELECT count(*) n FROM users').n;
 const beforeIdentities=query('SELECT count(*) n FROM bot_identities').n;
 const memberEvent={type:'group_join',group_id:123456,secret:env.VK_CALLBACK_SECRET,event_id:'member-1',object:{user_id:99999,join_type:'join'}};
 async function memberHook(payload,expected=200){
  const res=await fetch(base+'/api/bots/webhook/vk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  assert.equal(res.status,expected);
  if(expected===200)assert.equal(await res.text(),'ok');
 }
 await memberHook({...memberEvent,secret:'wrong'},403);
 await memberHook({...memberEvent,group_id:321},403);
 await memberHook({...memberEvent,event_id:''},400);
 await memberHook(memberEvent);await memberHook(memberEvent);
 await memberHook({...memberEvent,type:'group_leave',event_id:'member-2'});
 await memberHook(memberEvent); // Replay cannot restore membership.
 await memberHook({...memberEvent,event_id:'member-3',object:{user_id:12345}});
 const membership=await api('/admin/bots/vk-membership',admin.token);
 assert.deepEqual({...membership,lastReceivedAt:0},{enabled:true,retentionDays:90,observed:2,lastObservedJoined:1,joinEvents:2,leaveEvents:1,lastReceivedAt:0,coverage:'callback_observed_only'});
 await api('/admin/bots/vk-membership',driver.token,undefined,403);
 assert.equal(query('SELECT count(*) n FROM users').n,beforeUsers);
 assert.equal(query('SELECT count(*) n FROM bot_identities').n,beforeIdentities);
 assert.equal(query('SELECT count(*) n FROM bot_outbox').n,0);
 assert.equal(query('SELECT count(*) n FROM bot_inbox').n,0);
 assert.equal(captured.length,0);
 assert.equal(query('SELECT count(*) n FROM vk_membership_events').n,3);
 assert(rows('SELECT member_key FROM vk_membership_members').every(x=>/^[a-f0-9]{64}$/.test(x.member_key)));
 const reason='Изолированное тестирование';
 await api('/admin/bots/channel',admin.token,{platform:'telegram',enabled:true,reason});
 await api('/admin/bots/channel',admin.token,{platform:'vk',enabled:true,reason});
 let seq=0;
 async function hook(platform,externalId,text,expected=200,extra={}){
  const key=++seq,payload=platform==='telegram'?{update_id:key,message:{from:{id:externalId},chat:{id:externalId,type:'private'},text}}:{type:'message_new',group_id:123456,secret:env.VK_CALLBACK_SECRET,event_id:String(key),object:{message:{from_id:externalId,peer_id:externalId,text}}};
  const res=await fetch(base+'/api/bots/webhook/'+platform,{method:'POST',headers:{'content-type':'application/json',...(platform==='telegram'?{'x-telegram-bot-api-secret-token':env.TELEGRAM_WEBHOOK_SECRET}:{})},body:JSON.stringify({...payload,...extra})});assert.equal(res.status,expected,await res.text());
  if(expected===200&&!extra.group_id)await wait(()=>!!query('SELECT id FROM bot_inbox WHERE platform=? AND event_key=?',platform,String(key))&&query('SELECT status FROM bot_inbox WHERE platform=? AND event_key=?',platform,String(key))?.status!=='pending'&&query('SELECT status FROM bot_inbox WHERE platform=? AND event_key=?',platform,String(key))?.status!=='processing');
  return {key,payload};
 }
 async function wait(fn){const start=Date.now();while(!fn()){if(Date.now()-start>12000)throw Error('Timed out: '+output);await new Promise(r=>setTimeout(r,40));}}
 const ident=(p,e)=>query('SELECT * FROM bot_identities WHERE platform=? AND external_id=?',p,String(e));
 const st=(p,e)=>JSON.parse(ident(p,e).state_json);
 const lastDialog=(p,e)=>JSON.parse(query("SELECT payload FROM bot_outbox WHERE identity_id=? AND kind='dialog' ORDER BY id DESC LIMIT 1",ident(p,e).id).payload);
 async function link(p,e,user,pending='profile'){
  await hook(p,e,pending);const url=lastDialog(p,e).buttons[0][0].url,token=url.split('/').at(-1);
  const info=await api('/bots/link/info',user.token,{token});assert.equal(info.externalId,String(e));
  await api('/bots/link/prepare',user.token,{token:'bad'},410);
  const prep=await api('/bots/link/prepare',user.token,{token});
  assert.equal(ident(p,e).user_id,null,'site alone must never link');
  await hook(p,e,prep.code);assert.equal(ident(p,e).user_id,user.user.id);
  assert.equal(query('SELECT * FROM bot_links WHERE token_hash=?',botHash(token)),undefined,'link is single use');
 }
 async function chooseCity(p,e,name){await hook(p,e,name);const s=st(p,e);assert(s.choices.length);await hook(p,e,'pick:'+s.choice+':0');}
 const date=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
 async function subscribe(p,e,from,to,reverse=false,timeRange='anytime',maxPrice='anyprice'){
  await hook(p,e,'subscribe');await chooseCity(p,e,from);await chooseCity(p,e,to);
  await hook(p,e,date);await hook(p,e,date);await hook(p,e,reverse?'yes':'no');if(p==='vk'){await hook(p,e,timeRange);await hook(p,e,maxPrice);}await hook(p,e,'30');
  await hook(p,e,'savesub:'+st(p,e).key);
 }
 const initialUsers=query('SELECT count(*) n FROM users').n;
 await hook('telegram',101,'/start');await hook('vk',202,'Начать');
 assert.match(lastDialog('telegram',101).text,/^Привет! Это «По пути»/);
 assert.match(lastDialog('telegram',101).text,/кнопку приложения внизу чата/);
 assert.equal(lastDialog('vk',202).text,'По пути — найдите попутчиков или предложите поездку.');
 await link('telegram',101,p1);await link('vk',202,p1);
 assert.equal(query('SELECT count(*) n FROM users').n,initialUsers,'linking must not duplicate users');
 await link('telegram',303,driver);
 await link('telegram',404,admin);assert.equal(query('SELECT count(*) n FROM users').n,initialUsers,'administrator links the existing account instead of creating a duplicate');
 await hook('telegram',404,'/api/admin/bots/channel');assert.equal(query("SELECT enabled FROM bot_settings WHERE platform='telegram'").enabled,1,'chat input never opens administrative API operations');
 await subscribe('telegram',101,'Нефтекамск','Ижевск',true);
 await subscribe('vk',202,'Нефтекамск','Ижевск',false,'07:00–09:00','600');
 const vkSub=query('SELECT id FROM bot_route_subscriptions WHERE identity_id=?',ident('vk',202).id);
 assert.deepEqual({...query('SELECT time_from,time_to,max_price FROM vk_route_subscription_filters WHERE subscription_id=?',vkSub.id)},{time_from:'07:00',time_to:'09:00',max_price:600});
 await subscribe('vk',202,'Нефтекамск','Ижевск',false,'08:00–08:00','500'); // overlap must still deliver once
 await subscribe('telegram',101,'Нефтекамск','Уфа');
 await subscribe('telegram',101,'Нефтекамск','Ижевск',true); // overlapping subscriptions deduplicate deliveries
 assert.equal(query('SELECT count(*) n FROM bot_route_subscriptions').n,5);
 // Publish through the real bot wizard and existing road/ride handler.
 await hook('telegram',303,'publish');await chooseCity('telegram',303,'Нефт');await chooseCity('telegram',303,'Ижевск');
 for(const value of [date,'08:00','3','500','Lada Vesta'])await hook('telegram',303,value);
 const preview=st('telegram',303);assert.equal(preview.step,'preview');assert(preview.data.routeQuoteId);
 const confirm='savepublish:'+preview.key;const update=await hook('telegram',303,confirm);
 const ride=query('SELECT * FROM rides WHERE driver_id=?',driver.user.id);assert(ride);assert.equal(ride.departure_timezone,'Asia/Yekaterinburg');
 await wait(()=>query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=?",ride.id).n===2);
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND identity_id=? AND ref_id=?",ident('telegram',101).id,ride.id).n,1);
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND identity_id=? AND ref_id=?",ident('vk',202).id,ride.id).n,1,'overlapping VK filters deduplicate');
 // Same webhook delivery (including confirmation) cannot publish or notify twice.
 const duplicate=await fetch(base+'/api/bots/webhook/telegram',{method:'POST',headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':env.TELEGRAM_WEBHOOK_SECRET},body:JSON.stringify(update.payload)});assert.equal(duplicate.status,200);
 assert.equal(query('SELECT count(*) n FROM rides WHERE driver_id=?',driver.user.id).n,1);
 const appState=await api('/state',driver.token);assert(appState.rides.some(r=>r.id===ride.id));
 // Exact route filtering including other cities, dates, reverse and inactive subscriptions.
 const create=async(from,to,day=date,time='09:00',price=600,seats=3)=>api('/rides',driver.token,{from,to,date:day,time,seats,price,car:'Lada',departureAt:day+'T'+time+':00+05:00',estimatedDurationMinutes:120});
 const unrelated=await create('Москва','Казань'),reverse=await create('Ижевск','Нефтекамск'),wrongDate=await create('Нефтекамск','Ижевск',new Date(Date.now()+5*86400000).toISOString().slice(0,10));
 const tooLate=await create('Нефтекамск','Ижевск',date,'15:00',500,1),tooExpensive=await create('Нефтекамск','Ижевск',date,'08:30',601,1);
 await wait(()=>query('SELECT count(*) n FROM bot_ride_events WHERE done=0').n===0);
 for(const item of [tooLate,tooExpensive]){
  assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=? AND identity_id=?",item.id,ident('vk',202).id).n,0);
  assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=? AND identity_id=?",item.id,ident('telegram',101).id).n,1);
 }
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=?",unrelated.id).n,0);
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=?",wrongDate.id).n,0);
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='new_ride' AND ref_id=?",reverse.id).n,1);
 await subscribe('vk',202,'Уфа','Нефтекамск'); // both explicit skip buttons
 assert(query("SELECT s.id FROM bot_route_subscriptions s LEFT JOIN vk_route_subscription_filters f ON f.subscription_id=s.id WHERE s.identity_id=? AND s.origin='уфа' AND f.subscription_id IS NULL",ident('vk',202).id));
 // Shared search respects number of passengers; guest search does not create an app account.
 await hook('vk',909,'search');await chooseCity('vk',909,'Нефтекамск');await chooseCity('vk',909,'Ижевск');await hook('vk',909,date);await hook('vk',909,'2');
 assert.equal(st('vk',909).flow,'results');assert.equal(query('SELECT count(*) n FROM users').n,initialUsers);
 await link('vk',909,p2,'book:'+ride.id);assert.equal(st('vk',909).flow,'book');assert.equal(st('vk',909).rideId,ride.id);assert.equal(st('vk',909).seats,2);
 await hook('telegram',101,'search');await chooseCity('telegram',101,'Нефтекамск');await chooseCity('telegram',101,'Ижевск');await hook('telegram',101,date);await hook('telegram',101,'2');
 await hook('telegram',101,'book:'+ride.id);await hook('telegram',101,'confirmbook:'+st('telegram',101).key);
 const booking=query('SELECT * FROM requests WHERE ride_id=? AND user_id=?',ride.id,p1.user.id);assert.equal(booking.seats,2);
 const other=await api('/requests',p2.token,{rideId:ride.id,seats:2});
 // Concurrent accept requests across API and bot share one transaction/capacity constraint.
 await hook('telegram',303,'requests:'+ride.id+':0');
 assert.equal(JSON.parse(query("SELECT payload FROM bot_outbox WHERE json_extract(payload,'$.requestCardId')=? LIMIT 1",booking.id).payload).text,'','queued request cards resolve personal names at delivery time');
 await hook('telegram',303,'accept:'+booking.id);
 await api('/requests/'+other.id+'/accept',driver.token,{},409);
 const state=await api('/state',p1.token);assert.equal(state.rides.find(r=>r.id===ride.id).occupiedSeats,2);assert.equal(state.requests.find(q=>q.id===booking.id).seats,2);
 assert.equal((await api('/search?'+new URLSearchParams({from:'Нефтекамск',to:'Ижевск',date,seats:'2',type:'private'}),p1.token)).private.items.length,0);
 assert.throws(()=>db.prepare("UPDATE requests SET status='accepted' WHERE id=?").run(other.id),/Booking capacity exceeded/);
 assert(query("SELECT id FROM bot_outbox WHERE identity_id=? AND kind='notification' AND ref_id IN (SELECT id FROM notifications WHERE kind='booking_status')",ident('vk',202).id));
 await hook('vk',202,'chat:'+booking.id);await hook('vk',202,'Здравствуйте, буду вовремя');assert(query('SELECT id FROM messages WHERE from_id=? AND to_id=?',p1.user.id,driver.user.id));
 const plan={from:'Нефтекамск',to:'Ижевск',date,time:'10:00',departureTimeZone:'Asia/Yekaterinburg',destinationTimeZone:'Europe/Samara',estimatedDurationMinutes:120,reason:'Изменение времени в тесте'};
 await api('/rides/'+ride.id+'/route',driver.token,plan);
 const noteCount=query("SELECT count(*) n FROM notifications WHERE kind='route_changed'").n;
 const repeatedEdit=await api('/rides/'+ride.id+'/route',driver.token,plan);assert.equal(repeatedEdit.repeated,true);assert.equal(query("SELECT count(*) n FROM notifications WHERE kind='route_changed'").n,noteCount);
 assert(query("SELECT id FROM bot_outbox WHERE identity_id=? AND ref_id IN (SELECT id FROM notifications WHERE kind='route_changed')",ident('telegram',101).id));
 await api('/rides/'+ride.id+'/cancel',driver.token,{});assert(query("SELECT id FROM bot_outbox WHERE identity_id=? AND ref_id IN (SELECT id FROM notifications WHERE kind='ride_cancelled')",ident('vk',202).id));
 // An informational broadcast is explicitly prepared, confirmed and consent-filtered twice.
 await hook('telegram',101,'marketing:on');
 const draft=await api('/admin/bots/broadcast/draft',admin.token,{platform:'all',text:'Информация сервиса',reason});assert.equal(draft.recipients,1);
 assert.equal(query("SELECT count(*) n FROM bot_outbox WHERE kind='broadcast'").n,0);
 await api('/admin/bots/broadcast/confirm',admin.token,{id:draft.id,confirm:true,reason});
 await wait(()=>query("SELECT count(*) n FROM bot_outbox WHERE kind='broadcast' AND ref_id=?",draft.id).n===1);
 await hook('telegram',101,'marketing:off');
 await hook('vk',909,'marketing:on');await hook('vk',909,'/stop');assert.equal(query('SELECT granted FROM privacy_consents WHERE user_id=? AND category=?',p2.user.id,'bot_information_vk').granted,0);await hook('vk',909,'/start');assert.equal(ident('vk',909).marketing,0,'restart does not silently restore consent');
 // Campaign clicks are real HTTP redirects, web logins and bot starts attribute to shared users.
 const camp=await api('/admin/bots/campaign',admin.token,{source:'Сообщество Нефтекамска',reason});
 const click=await fetch(base+'/r/'+camp.code+'/app',{redirect:'manual'});assert.equal(click.status,302);const cookie=click.headers.get('set-cookie').split(';')[0];
 const p3=await api('/register','',{username:'new_invited',password:'test-password'});
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({username:'new_invited',password:'test-password'})});assert.equal(login.status,200);
 const a=query('SELECT * FROM bot_attributions WHERE user_id=?',p3.user.id);assert.equal(a.code,camp.code);assert.equal(a.is_new,1);
 const summary=await api('/admin/bots/summary',admin.token);assert.equal(summary.rides,1);assert.equal(summary.bookings,1);assert(summary.campaigns.some(c=>c.code===camp.code&&c.clicks===1&&c.newUsers===1));
 await api('/admin/bots/channel',p1.token,{platform:'vk',enabled:false,reason},403);
 const forged=await fetch(base+'/api/bots/webhook/telegram',{method:'POST',headers:{'content-type':'application/json'},body:'{"update_id":111}'});assert.equal(forged.status,403);
 await hook('vk',202,'hello',403,{group_id:1});
 const confirmation=await fetch(base+'/api/bots/webhook/vk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'confirmation',group_id:123456,secret:env.VK_CALLBACK_SECRET})});assert.equal(await confirmation.text(),env.VK_CONFIRMATION_CODE);
 // Block/deletion remove transport identifiers and any possibility of continuing to send.
 await api('/account/delete',p1.token,{confirmation:'DELETE_MY_ACCOUNT',password:'bot-test-password'});
 assert.equal(query('SELECT count(*) n FROM bot_identities WHERE user_id=?',p1.user.id).n,0);
 assert.equal(query("SELECT count(*) n FROM bot_identities WHERE external_id IN ('101','202')").n,0);
 assert.equal(query('SELECT count(*) n FROM bot_route_subscriptions').n,0);
 assert.equal(query('SELECT count(*) n FROM vk_route_subscription_filters').n,0,'unlink/erasure removes VK filters');
 assert.equal(query('PRAGMA integrity_check').integrity_check,'ok');
 assert.equal(query('PRAGMA foreign_key_check'),undefined);
 assert(captured.some(r=>r.path.includes('/telegram/')&&r.body.chat_id==='303'));
 assert(captured.some(r=>r.path.includes('/vk/')&&r.body.peer_id==='202'));
 assert(!/\[bots-worker\] failed/.test(output),output);
 console.log('PASS: Telegram/VK webhooks, double-confirmed linking, guest search, exact subscriptions, shared publication/booking/chat, capacity, notifications, referrals, consent and erasure');
}finally{
 if(db)db.close();if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}
 fixture.close();await once(fixture,'close');await road.stop();await rm(dir,{recursive:true,force:true});
}
