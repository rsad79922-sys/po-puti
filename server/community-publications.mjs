import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {fail} from './lifecycle.mjs';
import {publicCommunityCity} from './routing.mjs';
import {publicationConfiguration,communityPublicationTransport} from './community-publications-transport.mjs';
const clean=value=>String(value??'').normalize('NFC').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').replace(/@/g,'＠').replace(/\[/g,'［').replace(/\]/g,'］').trim();
const publicUrl=(platform,target,postId,channelUrl)=>platform==='vk'?'https://vk.com/wall'+target+'_'+postId:channelUrl&&/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}$/.test(channelUrl)?channelUrl+'/'+postId:'';
export function publicationRideId(reference,origin){
 const raw=String(reference||'').trim();if(/^[A-Za-z0-9_-]{1,100}$/.test(raw))return raw;
 try{const u=new URL(raw);if(u.origin!==origin)return '';return decodeURIComponent((u.hash.match(/^#\/ride\/([^/?#]+)$/)||u.pathname.match(/^\/ride\/([^/?#]+)$/))?.[1]||'');}catch{return ''}
}
export function enqueueCommunityRide(life,reference,origin,{platforms=['telegram','vk']}={}){
 const {get,all,run,tx,clock}=life,rideId=publicationRideId(reference,origin);
 if(!get('SELECT id FROM rides WHERE id=?',rideId))throw fail('Поездка не найдена',404);
 const settings=all("SELECT * FROM community_publication_settings WHERE enabled=1 AND target<>''").filter(s=>platforms.includes(s.platform));
 if(!settings.length)throw fail('Сначала подключите и включите публикации в сообществах',409);
 return tx(()=>{
  run('INSERT OR IGNORE INTO community_ride_revisions(ride_id) VALUES(?)',rideId);
  for(const s of settings){
   run('INSERT OR IGNORE INTO community_publications(id,ride_id,platform,target,created,updated) VALUES(?,?,?,?,?,?)',randomBytes(16).toString('hex'),rideId,s.platform,s.target,clock(),clock());
   run("UPDATE community_publications SET status='pending',attempts=0,next_attempt=0,verified_at=CASE WHEN post_id IS NOT NULL THEN NULL ELSE verified_at END,updated=? WHERE ride_id=? AND platform=? AND target=? AND status<>'sending' AND NOT(post_id IS NULL AND (status='uncertain' OR create_uncertain=1))",clock(),rideId,s.platform,s.target);
  }
  return all('SELECT id,ride_id,platform,status,remote_url FROM community_publications WHERE ride_id=?',rideId);
 });
}

export function createCommunityPublications(life,{env=process.env,privacy,describeRide,transport=communityPublicationTransport({env})}={}){
 const {get,all,run,tx,clock}=life,config=publicationConfiguration(env);
 let timer=null,inFlight=null,stopped=false,lastCatchup=0;
 function enqueue(rideId,options){
  return enqueueCommunityRide(life,rideId,env.PUBLIC_ORIGIN,options);
 }
 function preference(rideId){return get('SELECT allowed,revision FROM vk_ride_publication_preferences WHERE ride_id=?',rideId)||{allowed:1,revision:0};}
 function setPreference(rideId,allowed){
  const old=preference(rideId);if(Boolean(old.allowed)===allowed)return;
  run('INSERT INTO vk_ride_publication_preferences(ride_id,allowed,revision) VALUES(?,?,1) ON CONFLICT(ride_id) DO UPDATE SET allowed=excluded.allowed,revision=revision+1',rideId,Number(allowed));
  run("UPDATE community_publications SET status='pending',attempts=0,next_attempt=0,updated=? WHERE ride_id=? AND platform='vk' AND status<>'sending' AND NOT(post_id IS NULL AND (status='uncertain' OR create_uncertain=1))",clock(),rideId);
 }
 function snapshot(job){
  const reference=new URL('/',env.PUBLIC_ORIGIN);reference.searchParams.set('utm_source',job.platform);reference.searchParams.set('utm_medium','community');reference.searchParams.set('publication',job.id);reference.hash='/ride/'+encodeURIComponent(job.ride_id);
  const referenceUrl=reference.href,r=get('SELECT r.*,u.name driver_name,u.blocked_at FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.id=?',job.ride_id);
  if(!r||(job.platform==='vk'&&!preference(job.ride_id).allowed)||r.blocked_at||r.moderation_blocked||privacy.isUnavailable(r.driver_id))return {text:'⛔ Объявление недоступно.',buttons:[],referenceUrl,visibility:'unavailable',publishable:false,nextRefresh:0};
  const p=describeRide(r),available=Math.max(0,p.seats-p.occupiedSeats),rating=life.ratingFor(r.driver_id),cancelled=!!r.cancelled,scheduled=p.phase==='scheduled',bookable=!cancelled&&scheduled&&available>0;
  const visibility=cancelled?'cancelled':!scheduled?'departed':available<1?'full':'active';
  const title=cancelled?'⛔ Поездка отменена':!scheduled?'🕒 Отправление состоялось':available<1?'🚘 Все места заняты':'🚘 Поездка «По пути»';
  const price=r.price==null?'По договорённости':r.price+' ₽ за место',stars=rating.average==null?'ещё нет оценок':Number(rating.average).toLocaleString('ru-RU',{maximumFractionDigits:2});
  let text=`${title}\n\n${clean(r.origin)} → ${clean(r.destination)}\n📅 ${r.date}, ${r.time}${r.departure_offset?' (UTC'+r.departure_offset+')':''}\n💺 Свободных мест: ${available}\n💰 ${price}\n🚙 ${clean(r.car)||'Автомобиль не указан'}\n👤 ${clean(r.driver_name)}\n⭐ Рейтинг водителя: ${stars}`;
  const label=bookable?'Забронировать место':'Подробнее о поездке';
  if(job.platform==='vk'){
   const from=publicCommunityCity(r.origin),to=publicCommunityCity(r.destination),route=from&&to?from+' → '+to:'Маршрут указан в приложении';
   // VK is a public wall: never export name, vehicle free text, photo, phone, pickup/dropoff, or comments.
   text=`${title}\n\n${route}\n📅 ${r.date}, ${r.time}${r.departure_offset?' (UTC'+r.departure_offset+')':''}\n💺 Свободных мест: ${available}\n💰 ${price}\n⭐ Рейтинг водителя: ${stars}\n\n${label}: ${referenceUrl}`;
  }
  return {text,buttons:[[{text:label,url:referenceUrl}]],referenceUrl,visibility,publishable:!cancelled&&scheduled,nextRefresh:scheduled?(p.departureAt?Date.parse(p.departureAt)+1000:clock()+60000):0};
 }
 function summary(){return {
  channels:all('SELECT * FROM community_publication_settings').map(s=>({...s,configured:config[s.platform].ready&&s.target===config[s.platform].target})),
  queues:all('SELECT platform,status,count(*) total FROM community_publications GROUP BY platform,status'),
  worker:get("SELECT * FROM background_state WHERE name='community_publications'"),
  recent:all('SELECT id,ride_id,platform,target,status,post_id,remote_url,visibility,attempts,last_error,verified_at,updated FROM community_publications ORDER BY updated DESC LIMIT 25')
 };}
 function toggle(platform,enabled){
  if(!['telegram','vk'].includes(platform)||typeof enabled!=='boolean')throw fail('Выберите платформу и состояние');
  const s=get('SELECT * FROM community_publication_settings WHERE platform=?',platform);
  if(enabled&&(!config[platform].ready||s.target!==config[platform].target))throw fail('Сначала проверьте канал и права публикации через защищённую настройку',409);
  run('UPDATE community_publication_settings SET enabled=? WHERE platform=?',Number(enabled),platform);if(enabled)lastCatchup=0;return {ok:true};
 }
 function retry(id){
  const p=get('SELECT * FROM community_publications WHERE id=?',id);if(!p)throw fail('Публикация не найдена',404);
  if(p.status==='sending')throw fail('Отправка уже выполняется',409);
  if(!p.post_id&&p.platform==='telegram'&&p.status==='uncertain')throw fail('Результат отправки Telegram неизвестен. Сначала сверьте сообщение в канале; повтор может создать дубль.',409);
  run("UPDATE community_publications SET status='retry',attempts=0,next_attempt=0,updated=? WHERE id=?",clock(),id);return {ok:true};
 }
 function due(){
  return ['telegram','vk'].flatMap(platform=>{
   const c=config[platform];if(!c.ready)return [];
   const row=get("SELECT p.* FROM community_publications p JOIN community_publication_settings s ON s.platform=p.platform WHERE p.platform=? AND s.enabled=1 AND s.paused_until<=? AND p.target=s.target AND p.target=? AND p.status IN ('pending','retry') AND p.next_attempt<=? ORDER BY p.next_attempt,p.created,p.id LIMIT 1",platform,clock(),c.target,clock());return row?[row]:[];
  });
 }
 function catchup(){
  if(clock()-lastCatchup<60000)return;lastCatchup=clock();
  for(const s of all("SELECT * FROM community_publication_settings WHERE enabled=1 AND enabled_at>0 AND target<>''"))run(`INSERT OR IGNORE INTO community_publications(id,ride_id,platform,target,created,updated) SELECT lower(hex(randomblob(16))),r.id,?,?,r.created,? FROM rides r WHERE r.created>=? AND NOT EXISTS(SELECT 1 FROM community_publications p WHERE p.ride_id=r.id AND p.platform=? AND p.target=?) ORDER BY r.created,r.id LIMIT 100`,s.platform,s.target,clock(),s.enabled_at,s.platform,s.target);
  run("UPDATE community_publications SET status='pending',next_attempt=0,updated=? WHERE status IN ('published','withdrawn') AND next_refresh>0 AND next_refresh<=?",clock(),clock());
 }
 async function publish(initial){
  const lock=randomUUID(),revision=get('SELECT revision FROM community_ride_revisions WHERE ride_id=?',initial.ride_id)?.revision||1;
  if(!run("UPDATE community_publications SET status='sending',lock_token=?,attempts=attempts+1,updated=? WHERE id=? AND status IN ('pending','retry')",lock,clock(),initial.id).changes)return;
  let job=get('SELECT * FROM community_publications WHERE id=?',initial.id),view;
  const vkRevision=job.platform==='vk'?preference(job.ride_id).revision:0;
  const own=()=>get('SELECT * FROM community_publications WHERE id=? AND lock_token=?',job.id,lock);
  const reject=result=>{
   if(!own())return;
   const retryable=result.retry&&job.attempts<8;
   const uncertain=!job.post_id&&(result.ambiguous||job.create_uncertain);
   const unknownCreate=uncertain&&(job.platform==='telegram'||!retryable);
   const status=unknownCreate?'uncertain':result.code==='unknown_create_outcome'?'uncertain':retryable?'retry':'failed';
   const code=/^[a-z][a-z0-9_]{0,79}$/.test(result.code||'')?result.code:'publication_failed';
   const delay=Math.max(Number(result.retryAfter||0)*1000,Math.min(900000,2000*2**Math.min(job.attempts,8)));
   run('UPDATE community_publications SET status=?,last_error=?,next_attempt=?,create_uncertain=?,create_started=CASE WHEN post_id IS NULL AND ?=0 THEN NULL ELSE create_started END,lock_token=NULL,updated=? WHERE id=? AND lock_token=?',status,code,clock()+delay,Number(uncertain),Number(uncertain),clock(),job.id,lock);
   if(result.throttle)run('UPDATE community_publication_settings SET paused_until=? WHERE platform=?',clock()+delay,job.platform);
   console.error('[community-publications] '+job.platform+' '+code);
  };
  try{
   view=snapshot(job);const hash=createHash('sha256').update(JSON.stringify([view.text,view.buttons])).digest('hex');
   if(!job.post_id&&!view.publishable&&!job.create_started){run("UPDATE community_publications SET status='skipped',visibility=?,published_revision=?,last_error='ride_not_publishable',lock_token=NULL,updated=? WHERE id=? AND lock_token=?",view.visibility,revision,clock(),job.id,lock);return;}
   let result;
   if(!job.post_id&&job.platform==='vk'&&job.create_started&&(job.create_uncertain||!view.publishable||clock()-job.create_started>=3600000)){
    result=await transport.reconcile(job,view);
    if(result.ok){run('UPDATE community_publications SET post_id=?,create_uncertain=0 WHERE id=? AND lock_token=?',result.postId,job.id,lock);job={...job,post_id:result.postId,create_uncertain:0};}
    else if(result.code!=='post_not_found'||!view.publishable||clock()-job.create_started>=3600000){reject({...result,code:'unknown_create_outcome',retry:false});return;}
   }
   const unchanged=job.post_id&&job.payload_hash===hash&&job.verified_at;
   if(!unchanged){
    if(job.post_id)result=await transport.edit(job,view);
    else{
     run('UPDATE community_publications SET create_started=COALESCE(create_started,?) WHERE id=? AND lock_token=?',clock(),job.id,lock);job={...job,create_started:job.create_started||clock()};
     result=await transport.create(job,view);
     if(result.ok){run('UPDATE community_publications SET post_id=?,create_uncertain=0 WHERE id=? AND lock_token=?',result.postId,job.id,lock);job={...job,post_id:result.postId,create_uncertain:0};}
    }
    if(!result.ok){reject(result);return;}
    result=await transport.verify(job,view);if(!result.ok){reject(result);return;}
   }
   const current=own();if(!current)return;
   const latest=get('SELECT revision FROM community_ride_revisions WHERE ride_id=?',job.ride_id)?.revision||revision;
   const setting=get('SELECT * FROM community_publication_settings WHERE platform=?',job.platform);
   const dirty=latest!==revision||(job.platform==='vk'&&preference(job.ride_id).revision!==vkRevision)||!setting.enabled||setting.target!==job.target;
   run('UPDATE community_publications SET status=?,published_revision=?,payload_hash=?,visibility=?,remote_url=?,verified_at=?,next_refresh=?,attempts=0,last_error=\'\',next_attempt=0,lock_token=NULL,updated=? WHERE id=? AND lock_token=?',dirty?'pending':view.visibility==='unavailable'?'withdrawn':'published',revision,hash,view.visibility,publicUrl(job.platform,job.target,job.post_id,setting.public_url),unchanged?job.verified_at:clock(),view.nextRefresh,clock(),job.id,lock);
  }catch{reject({ok:false,code:'publication_worker_error',retry:true,ambiguous:!job.post_id});}
 }
 async function work(){run("UPDATE background_state SET last_started_at=? WHERE name='community_publications'",clock());catchup();await Promise.all(due().map(publish));run("UPDATE background_state SET last_finished_at=?,last_error='' WHERE name='community_publications'",clock());}
 function kick(){if(stopped||inFlight)return inFlight;inFlight=work().catch(()=>{run("UPDATE background_state SET last_error='worker_failed' WHERE name='community_publications'");console.error('[community-publications] failed')}).finally(()=>{inFlight=null});return inFlight;}
 function start(){
  if(timer||!config.telegram.ready&&!config.vk.ready)return;
  run("UPDATE community_publications SET status=CASE WHEN post_id IS NOT NULL OR platform='vk' OR create_started IS NULL THEN 'retry' ELSE 'uncertain' END,create_uncertain=CASE WHEN post_id IS NULL AND create_started IS NOT NULL THEN 1 ELSE create_uncertain END,last_error='worker_interrupted',lock_token=NULL WHERE status='sending'");
  timer=setInterval(kick,1000);timer.unref();kick();
 }
 async function stop(){stopped=true;if(timer)clearInterval(timer);if(inFlight)await inFlight;}
 return {enqueue,snapshot,summary,toggle,retry,start,stop,kick,preference,setPreference,configured:config};
}
