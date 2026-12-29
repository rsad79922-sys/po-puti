import {createHash,randomBytes,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import {fail} from './lifecycle.mjs';
import {botConfiguration,decodeBotUpdate,botTransport} from './bots-transport.mjs';
import {botConversations} from './bots-conversations.mjs';
import {botsAdmin} from './bots-admin.mjs';
import {createVkMembership} from './vk-membership.mjs';
import {normalizeVkRouteFilters,matchVkRouteFilters} from './vk-route-filters.mjs';

export const botHash=s=>createHash('sha256').update(s).digest('hex');
export const botDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const botCity=s=>String(s||'').normalize('NFC').trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
export const BOT_MENU=[['🔍 Найти поездку','search'],['🚘 Предложить поездку','publish'],['🔔 Подписаться на маршрут','subscribe'],['📅 Мои поездки','trips'],['👤 Мой профиль','profile'],['📲 Открыть приложение','app'],['🤝 Пригласить друга','invite'],['⚙️ Настройки','settings'],['❓ Помощь','help']];
const equal=(a,b)=>a&&b&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function createBots(life,{env=process.env,call,search,places,privacy,communityPublications=null,transport=botTransport({env})}={}) {
 const {get,all,run,tx,clock}=life,origin=env.PUBLIC_ORIGIN||'';
 let stopped=false,inFlight=null,timer=null,lastMaintenance=0;
 const configured=botConfiguration(env),vkMembership=createVkMembership(life,env);
 const identity=id=>get('SELECT * FROM bot_identities WHERE id=?',id);
 function actor(id,required=true) {
  const i=identity(id),u=i?.active&&i.user_id?get('SELECT * FROM users WHERE id=? AND blocked_at IS NULL',i.user_id):null;
  if(u&&!privacy.isUnavailable(u.id))return u;
  if(required)throw fail('Сначала привяжите аккаунт «По пути».',401);
  return null;
 }
 function setState(id,state) {run('UPDATE bot_identities SET state_json=?,state_at=? WHERE id=?',JSON.stringify(state),clock(),id);}
 function state(id) {const i=identity(id);return i&&i.state_at>clock()-86400000?JSON.parse(i.state_json):{};}
 function enqueue(id,key,kind,ref=null,payload={}) {
  return run('INSERT OR IGNORE INTO bot_outbox(identity_id,event_key,kind,ref_id,payload,next_attempt,created) VALUES(?,?,?,?,?,?,?)',id,key,kind,ref,JSON.stringify(payload),clock(),clock());
 }
 const appUrl=(path='/search')=>origin+'/#'+path;
 const buttonsApp=path=>[{label:'📲 Открыть приложение',url:appUrl(path)}];
 function trip(id,viewer) {
  const r=get('SELECT r.*,u.name driver,u.blocked_at FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.id=?',id);
  if(!r||r.blocked_at||privacy.isUnavailable(r.driver_id))throw fail('Поездка недоступна',404);
  if(r.moderation_blocked&&r.driver_id!==viewer&&!get("SELECT 1 FROM requests WHERE ride_id=? AND user_id=? AND status='accepted'",id,viewer||''))throw fail('Поездка недоступна',404);
  const occupied=get("SELECT COALESCE(sum(seats),0) n FROM requests WHERE ride_id=? AND status='accepted'",id).n;
  return {...r,available:Math.max(0,r.seats-occupied),rating:life.ratingFor(r.driver_id),viewerId:viewer||null,...life.describe(r)};
 }
 function tripText(r) {
  const rating=r.rating.average==null?'нет оценок':Number(r.rating.average).toLocaleString('ru-RU',{maximumFractionDigits:2});
  return `${r.origin} → ${r.destination}\n📅 ${r.date}, ${r.time}${r.departure_offset?' (UTC'+r.departure_offset+')':''}\n💺 Свободных мест: ${r.available}\n💰 ${r.price==null?'По договорённости':r.price+' ₽ за место'}\n🚙 ${r.car}\n👤 ${r.driver}\n⭐ Рейтинг водителя: ${rating}${r.cancelled?'\n⛔ Поездка отменена':''}${r.moderation_blocked?'\n⛔ Поездка скрыта модератором':''}`;
 }
 function tripButtons(r,book=true) {
  const result=[];
  if(book&&r.driver_id!==r.viewerId&&!r.cancelled&&!r.moderation_blocked&&r.phase==='scheduled'&&r.available>0)result.push([{label:'Забронировать',cmd:'book:'+r.id}]);
  result.push([{label:'Подробнее о поездке',cmd:'ride:'+r.id}],buttonsApp('/ride/'+r.id));return result;
 }
 function issueLink(id,pending) {
  const i=identity(id);if(!i?.active)throw fail('Подключение отключено',403);
  const token=randomBytes(32).toString('base64url');
  tx(()=>{run('DELETE FROM bot_links WHERE identity_id=?',id);run('INSERT INTO bot_links(token_hash,identity_id,expires) VALUES(?,?,?)',botHash(token),id,clock()+600000);setState(id,{flow:'link',pending});});
  return origin+'/#/bot-link/'+token;
 }
 function linkInfo(user,token,prepare=false) {
  if(typeof token!=='string'||!/^[\w-]{43}$/.test(token))throw fail('Ссылка недействительна или устарела',410);
  const link=get('SELECT l.*,i.platform,i.external_id,i.active FROM bot_links l JOIN bot_identities i ON i.id=l.identity_id WHERE token_hash=? AND expires>?',botHash(token),clock());
  if(!link||!link.active||link.attempts>=5)throw fail('Ссылка недействительна или устарела',410);
  if(link.pending_user_id&&link.pending_user_id!==user.id)throw fail('Ссылка уже подтверждается другим аккаунтом',409);
  const old=get('SELECT id FROM bot_identities WHERE user_id=? AND platform=? AND id<>?',user.id,link.platform,link.identity_id);
  if(old)throw fail('Аккаунт уже связан с другим ботом этой платформы. Сначала отключите прежнюю привязку в профиле.',409);
  if(identity(link.identity_id).user_id&&identity(link.identity_id).user_id!==user.id)throw fail('Этот бот уже связан с другим аккаунтом. Сначала отключите его в настройках.',409);
  if(!prepare)return {platform:link.platform,externalId:link.external_id,accountName:user.name};
  const code=String(randomInt(1000000)).padStart(6,'0');
  run('UPDATE bot_links SET pending_user_id=? WHERE token_hash=?',user.id,botHash(token));
  // Hash against the stored token hash so the raw link need not be persisted server-side.
  run('UPDATE bot_links SET code_hash=? WHERE token_hash=?',botHash(link.token_hash+':'+code),link.token_hash);
  return {platform:link.platform,externalId:link.external_id,accountName:user.name,code,expires:link.expires};
 }
 function finishLink(id,code) {
  const l=get('SELECT * FROM bot_links WHERE identity_id=? AND expires>?',id,clock());
  if(!l||l.attempts>=5||!l.pending_user_id)throw fail('Откройте ссылку из бота, войдите на сайте и подтвердите привязку.');
  run('UPDATE bot_links SET attempts=attempts+1 WHERE token_hash=?',l.token_hash);
  if(!/^\d{6}$/.test(code)||!equal(l.code_hash,botHash(l.token_hash+':'+code)))throw fail('Неверный код подтверждения. Код отображается на сайте.');
  const user=get('SELECT * FROM users WHERE id=? AND blocked_at IS NULL',l.pending_user_id);
  if(!user||privacy.isUnavailable(user.id))throw fail('Аккаунт недоступен',403);
  const i=identity(id),old=get('SELECT id FROM bot_identities WHERE user_id=? AND platform=? AND id<>?',user.id,i.platform,id);
  if(old||i.user_id&&i.user_id!==user.id)throw fail('Привязка уже существует. Отключите её в профиле.',409);
  const pending=state(id).pending;
  tx(()=>{run('UPDATE bot_identities SET user_id=? WHERE id=?',user.id,id);run('DELETE FROM bot_links WHERE identity_id=?',id);setState(id,{});attribute(user.id,id);});
  return {user,pending};
 }
 function unlink(id) {
  tx(()=>{const linked=identity(id);if(linked?.user_id)run('UPDATE privacy_consents SET granted=0,updated_at=? WHERE user_id=? AND category=?',clock(),linked.user_id,'bot_information_'+linked.platform);run('DELETE FROM bot_route_subscriptions WHERE identity_id=?',id);run('DELETE FROM bot_links WHERE identity_id=?',id);run("UPDATE bot_outbox SET status='cancelled',payload='{}' WHERE identity_id=? AND status IN ('pending','retry')",id);run("UPDATE bot_identities SET user_id=NULL,marketing=0,state_json='{}' WHERE id=?",id);});
 }
 function subscription(id,data,subscriptionId) {
  actor(id);
  const from=String(data.from||'').trim(),to=String(data.to||'').trim(),expires=Number(data.expires);
  if(!from||from.length>100||!to||to.length>100||botCity(from)===botCity(to)||!botDay(data.dateFrom)||!botDay(data.dateTo)||data.dateFrom>data.dateTo||data.dateTo<new Date(clock()).toISOString().slice(0,10)||!Number.isSafeInteger(expires)||expires<=clock()||typeof data.reverse!=='boolean')throw fail('Проверьте маршрут, даты и срок подписки');
  if(subscriptionId&&!get('SELECT id FROM bot_route_subscriptions WHERE id=? AND identity_id=?',subscriptionId,id))throw fail('Подписка не найдена',404);
  const subId=subscriptionId||randomUUID(),vk=identity(id).platform==='vk';
  const filters=vk?normalizeVkRouteFilters(data):null;
  const save=()=>run('INSERT INTO bot_route_subscriptions(id,identity_id,origin,destination,reverse,date_from,date_to,expires,created) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET origin=excluded.origin,destination=excluded.destination,reverse=excluded.reverse,date_from=excluded.date_from,date_to=excluded.date_to,expires=excluded.expires,active=1',subId,id,botCity(from),botCity(to),Number(data.reverse),data.dateFrom,data.dateTo,expires,clock());
  if(vk)tx(()=>{save();if(filters.timeFrom===null&&filters.maxPrice===null)run('DELETE FROM vk_route_subscription_filters WHERE subscription_id=?',subId);else run('INSERT INTO vk_route_subscription_filters VALUES(?,?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET time_from=excluded.time_from,time_to=excluded.time_to,max_price=excluded.max_price',subId,filters.timeFrom,filters.timeTo,filters.maxPrice);});else save();
  return subId;
 }
 function matches(i,r,eventCreated=clock()) {
  const criteria=`s.identity_id=? AND s.active=1 AND s.expires>? AND s.created<=? AND ? BETWEEN s.date_from AND s.date_to AND ((s.origin=? AND s.destination=?) OR (s.reverse=1 AND s.origin=? AND s.destination=?))`,params=[i.id,clock(),eventCreated,r.date,botCity(r.origin),botCity(r.destination),botCity(r.destination),botCity(r.origin)];
  if(i.platform!=='vk')return !!get(`SELECT 1 FROM bot_route_subscriptions s WHERE ${criteria} LIMIT 1`,...params);
  return all(`SELECT f.time_from,f.time_to,f.max_price FROM bot_route_subscriptions s LEFT JOIN vk_route_subscription_filters f ON f.subscription_id=s.id WHERE ${criteria}`,...params).some(f=>matchVkRouteFilters(f,r));
 }
 function campaign(user,{source='friend',rideId=null}={}) {
  if(rideId){const r=trip(rideId,user.id);if(r.driver_id!==user.id)throw fail('Поделиться объявлением может водитель',403);}
  let c=!rideId?get('SELECT * FROM bot_campaigns WHERE referrer_id=? AND ride_id IS NULL',user.id):get('SELECT * FROM bot_campaigns WHERE referrer_id=? AND ride_id=?',user.id,rideId);
  if(!c){const code=randomBytes(9).toString('base64url');run('INSERT INTO bot_campaigns(code,source,referrer_id,ride_id,created) VALUES(?,?,?,?,?)',code,source,user.id,rideId,clock());c=get('SELECT * FROM bot_campaigns WHERE code=?',code);}
  return {...c,links:campaignLinks(c.code)};
 }
 function campaignLinks(code) {return {telegram:origin+'/r/'+code+'/telegram',vk:origin+'/r/'+code+'/vk',app:origin+'/r/'+code+'/app'};}
 function source(id,code) {
  const c=get('SELECT * FROM bot_campaigns WHERE code=? AND active=1',code);if(!c)return null;
  run('INSERT OR IGNORE INTO bot_identity_sources VALUES(?,?,?)',id,code,clock());
  const user=actor(id,false);if(user)attribute(user.id,id);
  return c;
 }
 function attribute(userId,id,visitId='') {
  const s=visitId?get('SELECT code,created FROM bot_visits WHERE id=? AND created>?',visitId,clock()-7*86400000):get('SELECT code,created FROM bot_identity_sources WHERE identity_id=?',id);
  if(!s)return;
  const c=get('SELECT * FROM bot_campaigns WHERE code=? AND active=1',s.code),u=get('SELECT created FROM users WHERE id=?',userId);
  if(!c||!u||c.referrer_id===userId)return;
  run('INSERT OR IGNORE INTO bot_attributions VALUES(?,?,?,?)',userId,c.code,clock(),Number(u.created>=s.created));
 }
 function redirect(code,channel) {
  if(!['telegram','vk','app'].includes(channel))throw fail('Ссылка не найдена',404);
  const c=get('SELECT * FROM bot_campaigns WHERE code=? AND active=1',code);if(!c)throw fail('Ссылка недействительна',404);
  const targets={telegram:configured.telegram?'https://t.me/'+env.TELEGRAM_BOT_USERNAME+'?start=r_'+code:null,vk:configured.vk?'https://vk.com/write-'+env.VK_GROUP_ID+'?ref=r_'+code:null,app:appUrl(c.ride_id?'/ride/'+c.ride_id:'/search')};
  // Friend invitations should work even if a messenger bot is unavailable.
  // Keep the original channel attribution on links already sent to friends.
  const destination=c.referrer_id&&!c.ride_id&&c.source==='friend'?targets.app:targets[channel];
  if(!destination)throw fail('Этот бот пока не подключён',503);
  const visit=randomUUID();run('INSERT INTO bot_visits VALUES(?,?,?,?)',visit,code,channel,clock());
  return {url:destination,visit};
 }
 const ctx={life,env,vkMembership,identity,actor,state,setState,enqueue,appUrl,buttonsApp,trip,tripText,tripButtons,issueLink,finishLink,unlink,subscription,source,campaign,call,search,places,transport,communityPublications};
 const conversation=botConversations(ctx),admin=botsAdmin({...ctx,configured,campaignLinks,transport});
 function receive(platform,data,headers) {
  if(!configured[platform])throw fail('Бот не настроен',503);
  const decoded=decodeBotUpdate(platform,data,headers,env);
  if(decoded.error)throw fail('Неверный webhook',decoded.error);
  if(decoded.confirmation!==undefined)return decoded.confirmation;
  if(platform==='vk'&&decoded.membership){vkMembership.record(decoded);return 'ok';}
  if(decoded.ignore||!get('SELECT enabled FROM bot_settings WHERE platform=?',platform).enabled)return platform==='vk'?'ok':{ok:true};
  if(get('SELECT 1 FROM bot_inbox WHERE platform=? AND event_key=?',platform,decoded.key))return platform==='vk'?'ok':{ok:true};
  if(get("SELECT count(*) n FROM bot_inbox WHERE status IN ('pending','processing')").n>=10000)throw fail('Очередь временно заполнена',503);
  tx(()=>{
   let i=get('SELECT * FROM bot_identities WHERE platform=? AND external_id=?',platform,decoded.externalId);
   if(!i){const id=randomUUID();run('INSERT INTO bot_identities(id,platform,external_id,state_at,created) VALUES(?,?,?,?,?)',id,platform,decoded.externalId,clock(),clock());i=identity(id);}
   if(i.user_id&&(get('SELECT blocked_at FROM users WHERE id=?',i.user_id)?.blocked_at||privacy.isUnavailable(i.user_id)))return;
   if(get('SELECT count(*) n FROM bot_inbox WHERE identity_id=? AND created>?',i.id,clock()-60000).n>=120)return;
   if(get('SELECT count(*) n FROM bot_inbox WHERE identity_id=? AND created>?',i.id,clock()-3600000).n>=600)return;
   run('INSERT OR IGNORE INTO bot_inbox(platform,event_key,identity_id,payload,created) VALUES(?,?,?,?,?)',platform,decoded.key,i.id,JSON.stringify(decoded),clock());
  });
  kick();return platform==='vk'?'ok':{ok:true};
 }
 function fanout() {
  const event=get('SELECT * FROM bot_ride_events WHERE done=0 ORDER BY id LIMIT 1');
  if(event){
   const r=get('SELECT r.*,u.blocked_at FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.id=?',event.ride_id);
   if(!r||r.cancelled||r.moderation_blocked||r.blocked_at||life.describe(r).phase!=='scheduled'){run('UPDATE bot_ride_events SET done=1 WHERE id=?',event.id);return;}
   const batch=all(`SELECT DISTINCT i.rowid cursor,i.* FROM bot_route_subscriptions s JOIN bot_identities i ON i.id=s.identity_id JOIN users u ON u.id=i.user_id WHERE i.rowid>? AND i.active=1 AND i.user_id<>? AND u.blocked_at IS NULL AND s.active=1 AND s.expires>? AND s.created<=? AND ? BETWEEN s.date_from AND s.date_to AND ((s.origin=? AND s.destination=?) OR (s.reverse=1 AND s.origin=? AND s.destination=?)) ORDER BY i.rowid LIMIT 100`,event.cursor,r.driver_id,clock(),event.created,r.date,botCity(r.origin),botCity(r.destination),botCity(r.destination),botCity(r.origin));
   tx(()=>{for(const i of batch)if(matches(i,r,event.created))enqueue(i.id,'new_ride:'+r.id,'new_ride',r.id);run('UPDATE bot_ride_events SET cursor=?,done=? WHERE id=?',batch.at(-1)?.cursor||event.cursor,Number(batch.length<100),event.id);});
  }
  const b=get("SELECT * FROM bot_broadcasts WHERE status='queued' ORDER BY created LIMIT 1");
  if(b){const batch=all("SELECT rowid cursor,* FROM bot_identities WHERE rowid>? AND active=1 AND marketing=1 AND user_id IS NOT NULL AND created<=? AND (?='all' OR platform=?) ORDER BY rowid LIMIT 100",b.cursor,b.created,b.platform,b.platform);tx(()=>{for(const i of batch)enqueue(i.id,'broadcast:'+b.id,'broadcast',b.id);run('UPDATE bot_broadcasts SET cursor=?,status=? WHERE id=?',batch.at(-1)?.cursor||b.cursor,batch.length<100?'done':'queued',b.id);});}
 }
 function renderOutbox(out,i) {
  if(out.kind==='dialog'){
   const body=JSON.parse(out.payload);
   if(body.requestCardId){
    const q=get('SELECT q.*,u.name,u.blocked_at FROM requests q JOIN users u ON u.id=q.user_id WHERE q.id=?',body.requestCardId);if(!q||q.blocked_at||privacy.isUnavailable(q.user_id))return null;
    const r=trip(q.ride_id,i.user_id);if(r.driver_id!==i.user_id)return null;
    const buttons=(body.buttons||[]).map(row=>row.filter(b=>q.status==='pending'&&!r.cancelled&&r.phase==='scheduled'||!/^accept:|^reject:/.test(b.cmd||''))).filter(row=>row.length);
    return {text:q.name+' · '+q.seats+' мест · '+({pending:'ожидает решения',accepted:'подтверждена',rejected:'отклонена',cancelled:'отменена'}[q.status]||q.status)+'\n'+r.origin+' → '+r.destination,buttons};
   }
   if(!body.rideId)return body;
   const r=trip(body.rideId,i.user_id);let suffix=body.suffix||'';
   if(body.details)suffix+='\nПосадка: '+(r.pickup||r.origin)+'\nВысадка: '+(r.dropoff||r.destination)+'\n'+r.comment;
   if(body.requestId){const q=get('SELECT status,seats FROM requests WHERE id=? AND user_id=?',body.requestId,i.user_id||'');if(q)suffix+='\nВаша заявка: '+({pending:'ожидает решения',accepted:'подтверждена',rejected:'отклонена',cancelled:'отменена'}[q.status]||q.status)+' · '+q.seats+' мест';}
   const buttons=(body.buttons||[]).map(row=>row.filter(b=>r.phase==='scheduled'&&!r.cancelled&&r.available>0||!/^book:|^confirmbook:/.test(b.cmd||''))).filter(row=>row.length);
   return {text:tripText(r)+suffix,buttons};
  }
  const u=actor(i.id,false);if(!u)return null;
  if(out.kind==='broadcast'){if(!i.marketing)return null;const b=get('SELECT * FROM bot_broadcasts WHERE id=?',out.ref_id);return b&&b.status!=='cancelled'?{text:b.text,buttons:[[{label:'Отключить информационные сообщения',cmd:'marketing:off'}]]}:null;}
  if(out.kind==='new_ride'){
   const r=trip(out.ref_id,u.id);if(r.driver_id===u.id||r.cancelled||r.moderation_blocked||r.phase!=='scheduled'||r.available<1||!matches(i,r,out.created))return null;
   const header=get("SELECT body FROM bot_templates WHERE kind='new_ride'")?.body||'🚘 Новая поездка!';
   return {text:header+'\n\n'+tripText(r),buttons:tripButtons(r)};
  }
  const n=get('SELECT * FROM notifications WHERE id=? AND recipient_id=?',out.ref_id,u.id);if(!n)return null;
  const tpl=get('SELECT body FROM bot_templates WHERE kind=?',n.kind)?.body;
  let text=tpl||n.title+'\n'+n.message,buttons=[buttonsApp(n.target_path||'/notifications')];
  if(n.ride_id){try{const r=trip(n.ride_id,u.id);text+='\n\n'+tripText(r);buttons=tripButtons(r,false);}catch{}}
  if(n.kind==='booking_created'&&n.ride_id){const request=get("SELECT q.id,q.seats,u.name FROM requests q JOIN users u ON u.id=q.user_id WHERE q.ride_id=? AND q.status='pending' ORDER BY q.created DESC LIMIT 1",n.ride_id);if(request)buttons.unshift([{label:'📅 Заявки и поездки',cmd:'trips'}]);}
  return {text,buttons};
 }
 async function deliver() {
  for(let n=0;n<4&&!stopped;n++){
   const out=get(`SELECT o.* FROM bot_outbox o JOIN bot_identities i ON i.id=o.identity_id JOIN bot_settings s ON s.platform=i.platform WHERE o.status IN ('pending','retry') AND o.next_attempt<=? AND i.active=1 AND s.enabled=1 AND s.paused_until<=? AND i.last_sent<? ORDER BY o.id LIMIT 1`,clock(),clock(),clock()-1100);
   if(!out)break;
   const i=identity(out.identity_id);if(!configured[i.platform])break;
   let message;try{message=renderOutbox(out,i)}catch(error){if(!error.status)throw error;}
   if(!message){run("UPDATE bot_outbox SET status='cancelled' WHERE id=?",out.id);continue;}
   run("UPDATE bot_outbox SET status='sending',attempts=attempts+1 WHERE id=?",out.id);
   let result;try{result=await transport.send(i,message,out.id)}catch{result={ok:false,ambiguous:true,code:'transport_failure',retry:i.platform==='vk'};}
   // Opt-out/block/deletion can happen while HTTP is in flight: never reactivate a cancelled delivery.
   if(get('SELECT status FROM bot_outbox WHERE id=?',out.id)?.status!=='sending')continue;
   run('UPDATE bot_identities SET last_sent=? WHERE id=?',clock(),i.id);
   if(result.ok)run("UPDATE bot_outbox SET status='sent',delivered_at=?,last_error='' WHERE id=?",clock(),out.id);
   else {
    const status=result.retry&&out.attempts<7?'retry':result.ambiguous?'uncertain':'failed';
    const delay=Math.max(Number(result.retryAfter||0)*1000,Math.min(3600000,2000*2**out.attempts)+randomInt(1000));
    run('UPDATE bot_outbox SET status=?,last_error=?,next_attempt=? WHERE id=?',status,String(result.code||'send_failed').slice(0,80),clock()+delay,out.id);
    if(result.throttle)run('UPDATE bot_settings SET paused_until=? WHERE platform=?',clock()+delay,i.platform);
    if(result.blocked){run('UPDATE bot_identities SET active=0,marketing=0 WHERE id=?',i.id);run("UPDATE bot_outbox SET status='cancelled' WHERE identity_id=? AND status IN ('pending','retry')",i.id);}
   }
  }
 }
 async function work() {
  run("UPDATE background_state SET last_started_at=? WHERE name='bots'",clock());
  for(let n=0;n<4&&!stopped;n++){
   const msg=get("SELECT b.* FROM bot_inbox b JOIN bot_identities i ON i.id=b.identity_id JOIN bot_settings s ON s.platform=i.platform WHERE b.status='pending' AND s.enabled=1 ORDER BY b.id LIMIT 1");if(!msg)break;
   run("UPDATE bot_inbox SET status='processing' WHERE id=?",msg.id);
   try{await conversation(msg,JSON.parse(msg.payload));run("UPDATE bot_inbox SET status='done',payload='{}' WHERE id=?",msg.id);}catch(error){
    const text=error.status?error.message:'Не удалось завершить действие. Проверьте «Мои поездки» и повторите при необходимости.';
    enqueue(msg.identity_id,'inbox_error:'+msg.id,'dialog',null,{text,buttons:[[{label:'Главное меню',cmd:'menu'}]]});
    run("UPDATE bot_inbox SET status='failed',payload='{}',last_error=? WHERE id=?",error.status?'user_'+error.status:'processing_failed',msg.id);
   }
  }
  fanout();await deliver();
  if(clock()-lastMaintenance>60000){
   lastMaintenance=clock();run('DELETE FROM bot_links WHERE expires<=?',clock());
   run("UPDATE bot_identities SET state_json='{}' WHERE state_at<? AND state_json<>'{}'",clock()-86400000);
   run("UPDATE bot_outbox SET payload='{}' WHERE created<? AND status IN ('sent','failed','cancelled','uncertain')",clock()-7*86400000);
   run('DELETE FROM bot_visits WHERE created<?',clock()-90*86400000);
  }
  run("UPDATE background_state SET last_finished_at=?,last_error='' WHERE name='bots'",clock());
 }
 function kick() {
  if(stopped||inFlight)return inFlight;
  inFlight=work().catch(()=>{run("UPDATE background_state SET last_error='bots_worker_failed' WHERE name='bots'");console.error('[bots-worker] failed; inspect admin queue');}).finally(()=>{inFlight=null;});return inFlight;
 }
 function start() {
  vkMembership.start(); // Retention also runs when bot / membership processing is disabled.
  if(timer||!configured.telegram&&!configured.vk)return;
  // VK retries use the same persistent random_id; Telegram's ambiguous deliveries need reconciliation.
  run("UPDATE bot_outbox SET status=CASE WHEN identity_id IN (SELECT id FROM bot_identities WHERE platform='vk') THEN 'retry' ELSE 'uncertain' END,last_error='worker_interrupted' WHERE status='sending'");
  for(const m of all("SELECT id,identity_id FROM bot_inbox WHERE status='processing'"))enqueue(m.identity_id,'recovery:'+m.id,'dialog',null,{text:'Бот был перезапущен. Проверьте «Мои поездки» перед повтором действия.',buttons:[[{label:'Мои поездки',cmd:'trips'}]]});
  run("UPDATE bot_inbox SET status='failed',payload='{}',last_error='worker_interrupted' WHERE status='processing'");
  timer=setInterval(kick,1000);timer.unref();
 }
 async function stop(){vkMembership.stop();stopped=true;if(timer)clearInterval(timer);if(inFlight)await inFlight;}
 function api(user,path,method,data) {
  if(path==='/api/bots/link/info'&&method==='POST')return linkInfo(user,data.token);
  if(path==='/api/bots/link/prepare'&&method==='POST')return linkInfo(user,data.token,true);
  if(path==='/api/bots/accounts'&&method==='GET')return {items:all('SELECT id,platform,active,marketing FROM bot_identities WHERE user_id=?',user.id)};
  if(path==='/api/bots/unlink'&&method==='POST'){const i=identity(data.id);if(!i||i.user_id!==user.id)throw fail('Привязка не найдена',404);unlink(i.id);return {ok:true};}
  if(path==='/api/bots/invite'&&method==='POST')return campaign(user,{rideId:data.rideId||null});
  if(path.startsWith('/api/admin/bots/'))return admin(user,path,method,data);
  throw fail('Маршрут ботов не найден',404);
 }
 return {api,receive,redirect,attribute,start,stop,kick,configured};
}
