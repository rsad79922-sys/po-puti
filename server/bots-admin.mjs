import {randomBytes,randomUUID} from 'node:crypto';
import {fail} from './lifecycle.mjs';
const kinds=['new_ride','booking_created','booking_status','booking_cancelled','ride_cancelled','route_changed','chat_message'];
export function botsAdmin(c) {
 const {get,all,run,tx,clock,audit}=c.life;
 function summary() {
  return {
   channels:all('SELECT * FROM bot_settings').map(s=>({...s,configured:c.configured[s.platform],users:get('SELECT count(*) n FROM bot_identities WHERE platform=? AND user_id IS NOT NULL',s.platform).n,activeUsers:get('SELECT count(*) n FROM bot_identities WHERE platform=? AND active=1 AND user_id IS NOT NULL',s.platform).n,consented:get('SELECT count(*) n FROM bot_identities WHERE platform=? AND active=1 AND marketing=1 AND user_id IS NOT NULL',s.platform).n})),
   subscriptions:get('SELECT count(*) n FROM bot_route_subscriptions').n,
   activeSubscriptions:get('SELECT count(*) n FROM bot_route_subscriptions WHERE active=1 AND expires>?',clock()).n,
   rides:get("SELECT count(*) n FROM bot_operations WHERE kind='ride'").n,
   bookings:get("SELECT count(*) n FROM bot_operations WHERE kind='booking'").n,
   operations:all('SELECT platform,kind,count(*) count FROM bot_operations GROUP BY platform,kind'),
   queues:all('SELECT status,count(*) count FROM bot_outbox GROUP BY status'),
   worker:get("SELECT * FROM background_state WHERE name='bots'"),
   publications:c.communityPublications?.summary()||null,
   vkMembership:c.vkMembership?.summary()||null,
   templates:kinds.map(kind=>({kind,body:get('SELECT body FROM bot_templates WHERE kind=?',kind)?.body||''})),
   broadcasts:all('SELECT * FROM bot_broadcasts ORDER BY created DESC LIMIT 20'),
   campaigns:all(`SELECT c.*,(SELECT count(*) FROM bot_visits v WHERE v.code=c.code) clicks,(SELECT count(*) FROM bot_identity_sources s WHERE s.code=c.code) botStarts,(SELECT count(*) FROM bot_attributions a WHERE a.code=c.code AND a.is_new=1) newUsers,(SELECT count(DISTINCT r.driver_id) FROM rides r JOIN bot_attributions a ON a.user_id=r.driver_id WHERE a.code=c.code AND r.created>=a.created) drivers,(SELECT count(*) FROM rides r JOIN bot_attributions a ON a.user_id=r.driver_id WHERE a.code=c.code AND r.created>=a.created) rides,(SELECT count(*) FROM requests q JOIN bot_attributions a ON a.user_id=q.user_id WHERE a.code=c.code AND q.created>=a.created) bookings FROM bot_campaigns c ORDER BY c.created DESC LIMIT 100`).map(x=>({...x,links:c.campaignLinks(x.code)})),
   campaignChannels:all('SELECT channel,count(*) clicks FROM bot_visits GROUP BY channel'),
  };
 }
 return function admin(user,path,method,data) {
  if(user.role!=='admin')throw fail('Нет прав администратора',403);
  const p=new URL(path,'http://localhost'),route=p.pathname;
  if(route==='/api/admin/bots/summary'&&method==='GET')return summary();
  if(route==='/api/admin/bots/vk-membership'){
   if(method!=='GET')throw fail('Метод не поддерживается',405);
   return c.vkMembership.summary();
  }
  // MAX mini-app links are separate from Telegram/VK bot subscriptions.
  // Read only existing, authenticated account links; never expose provider IDs or phone hashes.
  if(route==='/api/admin/bots/max-accounts'){
   if(method!=='GET')throw fail('Метод не поддерживается',405);
   const page=Number(p.searchParams.get('page')||1),size=25;
   if(!Number.isInteger(page)||page<1||page>100000)throw fail('Неверная страница');
   const from=" FROM mini_accounts m JOIN users u ON u.id=m.user_id LEFT JOIN bonus_phone b ON b.user_id=u.id WHERE m.provider='max'";
   const counts=get("SELECT COUNT(*) total, COALESCE(SUM(CASE WHEN u.blocked_at IS NULL THEN 1 ELSE 0 END),0) active, COALESCE(SUM(CASE WHEN b.user_id IS NOT NULL THEN 1 ELSE 0 END),0) verified"+from);
   const items=all("SELECT u.id,u.name,u.username,u.role,u.blocked_at blockedAt,CASE WHEN b.user_id IS NOT NULL THEN 1 ELSE 0 END phoneVerified"+from+" ORDER BY u.created DESC,u.id LIMIT ? OFFSET ?",size,(page-1)*size).map(x=>({...x,phoneVerified:!!x.phoneVerified}));
   return {page,size,...counts,items};
  }

  if(route==='/api/admin/bots/messages'&&method==='GET'){
   const page=Number(p.searchParams.get('page')||1),status=p.searchParams.get('status')||'';
   if(!Number.isInteger(page)||page<1||page>100000)throw fail('Неверная страница');
   if(status&&!['pending','retry','sending','sent','failed','uncertain','cancelled'].includes(status))throw fail('Неверный статус');
   return {page,total:get("SELECT count(*) n FROM bot_outbox WHERE (?='' OR status=?)",status,status).n,items:all("SELECT o.id,i.platform,i.user_id,o.kind,o.ref_id,o.status,o.attempts,o.created,o.delivered_at,o.last_error FROM bot_outbox o JOIN bot_identities i ON i.id=o.identity_id WHERE (?='' OR o.status=?) ORDER BY o.id DESC LIMIT 25 OFFSET ?",status,status,(page-1)*25)};
  }
  if(method!=='POST')throw fail('Маршрут администрирования ботов не найден',404);
  const reason=typeof data.reason==='string'?data.reason.trim():'';if(!reason||reason.length>1000)throw fail('Укажите основание изменения (до 1000 символов)');
  if(route==='/api/admin/bots/publications/enqueue'){
   if(!c.communityPublications)throw fail('Модуль публикаций не установлен',503);
   const items=c.communityPublications.enqueue(String(data.rideId||''));audit(user,'community_publication',items[0]?.ride_id||'existing_ride','enqueue',null,{count:items.length},reason);return {items};
  }
  return tx(()=>{
   if(route==='/api/admin/bots/publications/channel'||route==='/api/admin/bots/publications/retry'){
    if(!c.communityPublications)throw fail('Модуль публикаций не установлен',503);
    const result=route.endsWith('/channel')?c.communityPublications.toggle(data.platform,data.enabled):c.communityPublications.retry(String(data.id));
    audit(user,'community_publication',String(data.id||data.platform),route.endsWith('/channel')?'toggle':'retry',null,route.endsWith('/channel')?{enabled:data.enabled}:{retry:true},reason);return result;
   }
   if(route==='/api/admin/bots/channel') {
    if(!['telegram','vk'].includes(data.platform)||typeof data.enabled!=='boolean')throw fail('Выберите платформу и состояние');
    if(data.enabled&&!c.configured[data.platform])throw fail('Сначала настройте защищённые переменные окружения для этой платформы',409);
    const old=get('SELECT * FROM bot_settings WHERE platform=?',data.platform);run('UPDATE bot_settings SET enabled=? WHERE platform=?',Number(data.enabled),data.platform);
    audit(user,'bot',data.platform,'toggle',{enabled:!!old.enabled},{enabled:data.enabled},reason);return {ok:true};
   }
   if(route==='/api/admin/bots/template') {
    if(!kinds.includes(data.kind)||typeof data.body!=='string'||data.body.length>1000)throw fail('Неверный шаблон');
    const old=get('SELECT * FROM bot_templates WHERE kind=?',data.kind)||null;
    run('INSERT INTO bot_templates VALUES(?,?) ON CONFLICT(kind) DO UPDATE SET body=excluded.body',data.kind,data.body.trim());
    audit(user,'bot_template',data.kind,'edit',old,{body:data.body.trim()},reason);return {ok:true};
   }
   if(route==='/api/admin/bots/campaign') {
    if(typeof data.source!=='string'||!data.source.trim()||data.source.length>120)throw fail('Укажите название сообщества или источника');
    const code=randomBytes(9).toString('base64url');run('INSERT INTO bot_campaigns(code,source,created) VALUES(?,?,?)',code,data.source.trim(),clock());
    audit(user,'bot_campaign',code,'create',null,{source:data.source.trim()},reason);return {ok:true,code,links:c.campaignLinks(code)};
   }
   if(route==='/api/admin/bots/campaign/toggle') {
    if(typeof data.active!=='boolean'||!get('SELECT code FROM bot_campaigns WHERE code=?',String(data.code)))throw fail('Ссылка не найдена',404);
    run('UPDATE bot_campaigns SET active=? WHERE code=?',Number(data.active),data.code);audit(user,'bot_campaign',data.code,'toggle',null,{active:data.active},reason);return {ok:true};
   }
   if(route==='/api/admin/bots/broadcast/draft') {
    if(!['all','telegram','vk'].includes(data.platform)||typeof data.text!=='string'||!data.text.trim()||data.text.length>2000)throw fail('Проверьте платформу и текст (до 2000 символов)');
    const id=randomUUID();run('INSERT INTO bot_broadcasts(id,text,platform,created) VALUES(?,?,?,?)',id,data.text.trim(),data.platform,clock());
    const recipients=get("SELECT count(*) n FROM bot_identities i JOIN users u ON u.id=i.user_id WHERE i.active=1 AND i.marketing=1 AND u.blocked_at IS NULL AND (?='all' OR i.platform=?)",data.platform,data.platform).n;
    audit(user,'bot_broadcast',id,'draft',null,{platform:data.platform,recipients},reason);return {id,text:data.text.trim(),platform:data.platform,recipients};
   }
   if(route==='/api/admin/bots/broadcast/confirm'||route==='/api/admin/bots/broadcast/cancel') {
    const b=get('SELECT * FROM bot_broadcasts WHERE id=?',String(data.id));if(!b)throw fail('Рассылка не найдена',404);
    const cancel=route.endsWith('/cancel');
    if(!cancel&&data.confirm!==true)throw fail('Подтвердите подготовленную рассылку');
    if(!cancel&&b.status!=='draft')return {ok:true,repeated:true};
    run('UPDATE bot_broadcasts SET status=? WHERE id=?',cancel?'cancelled':'queued',b.id);
    if(cancel)run("UPDATE bot_outbox SET status='cancelled' WHERE kind='broadcast' AND ref_id=? AND status IN ('pending','retry')",b.id);
    audit(user,'bot_broadcast',b.id,cancel?'cancel':'confirm',{status:b.status},{status:cancel?'cancelled':'queued'},reason);return {ok:true};
   }
   throw fail('Маршрут администрирования ботов не найден',404);
  });
 };
}
