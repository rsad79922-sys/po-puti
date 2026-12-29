import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';

const DAY=86400000,HOUR=3600000;
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const norm=s=>String(s||'').trim().normalize('NFC').toLocaleLowerCase('ru').replace(/ё/g,'е');
import cityData from './bonus-cities.json' with {type:'json'};
const cities=cityData.map(([name,lat,lon])=>[name,[lat,lon]]);
const radians=v=>v*Math.PI/180;
function distance(a,b){const x=Math.sin(radians(b[0]-a[0])/2)**2+Math.cos(radians(a[0]))*Math.cos(radians(b[0]))*Math.sin(radians(b[1]-a[1])/2)**2;return 6371000*2*Math.asin(Math.sqrt(Math.min(1,x)))}
function nearest(lat,lon){return cities.map(([city,point])=>({city,meters:distance([lat,lon],point)})).sort((a,b)=>a.meters-b.meters)[0]}
const integer=(n,min,max)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;

export function verifyMaxContact(payload,external,token,now=Date.now()){
 if(!token||!external||typeof payload?.phone!=='string'||typeof payload?.authDate!=='string'||typeof payload?.hash!=='string')return null;
 const phone=payload.phone.replace(/^\+/,'');
 if(!/^\d{10,15}$/.test(phone)||!/^\d{10,13}$/.test(payload.authDate)||!(/^[a-f0-9]{64}$/i.test(payload.hash)))return null;
 const ts=Number(payload.authDate)*(payload.authDate.length===10?1000:1);
 if(!Number.isFinite(ts)||ts<now-5*60000||ts>now+30000)return null;
 const expected=createHmac('sha256',token).update('authDate='+payload.authDate+'\nphone='+phone+'\nuserId='+external).digest();
 if(!timingSafeEqual(expected,Buffer.from(payload.hash,'hex')))return null;
 return phone;
}

export function migrateBonuses(db){
 db.exec(`
 CREATE TABLE IF NOT EXISTS bonus_campaign(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,enabled_at INTEGER NOT NULL DEFAULT 0,start_at INTEGER NOT NULL DEFAULT 0,end_at INTEGER NOT NULL DEFAULT 0,driver INTEGER NOT NULL DEFAULT 100,passenger INTEGER NOT NULL DEFAULT 100,driver_cap INTEGER NOT NULL DEFAULT 500,user_cap INTEGER NOT NULL DEFAULT 600,budget INTEGER NOT NULL DEFAULT 5000,routes TEXT NOT NULL DEFAULT '[["Ижевск","Нефтекамск"]]',driver_text TEXT NOT NULL DEFAULT 'Получайте бонус за нового пассажира!',passenger_text TEXT NOT NULL DEFAULT 'Получите бонус за первую поездку!');
 INSERT OR IGNORE INTO bonus_campaign(id) VALUES(1);
 CREATE TABLE IF NOT EXISTS bonus_phone(user_id TEXT PRIMARY KEY REFERENCES users(id),phone_key TEXT NOT NULL UNIQUE,verified_at INTEGER NOT NULL,provider TEXT NOT NULL CHECK(provider='max'));
 CREATE TABLE IF NOT EXISTS bonus_contact_used(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bonus_key_guard(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS bonus_geo_pref(user_id TEXT PRIMARY KEY REFERENCES users(id),consent INTEGER NOT NULL,city TEXT NOT NULL DEFAULT '',updated_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bonus_geo_evidence(ride_id TEXT NOT NULL REFERENCES rides(id),user_id TEXT NOT NULL REFERENCES users(id),phase TEXT NOT NULL CHECK(phase IN ('departure','arrival')),received_at INTEGER NOT NULL,accuracy INTEGER NOT NULL,city_distance INTEGER NOT NULL,PRIMARY KEY(ride_id,user_id,phase));
 CREATE TABLE IF NOT EXISTS bonus_awards(id TEXT PRIMARY KEY,ride_id TEXT NOT NULL REFERENCES rides(id),user_id TEXT NOT NULL REFERENCES users(id),passenger_id TEXT NOT NULL REFERENCES users(id),passenger_key TEXT NOT NULL,user_key TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('driver','passenger')),amount INTEGER NOT NULL CHECK(amount>0),status TEXT NOT NULL CHECK(status IN ('pending','approved','paid','rejected')),reason TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(passenger_key,kind),UNIQUE(ride_id,passenger_id,kind));
 CREATE INDEX IF NOT EXISTS bonus_awards_user ON bonus_awards(user_id,created_at);
 CREATE INDEX IF NOT EXISTS bonus_awards_status ON bonus_awards(status,created_at);
 CREATE TRIGGER IF NOT EXISTS bonus_erasure AFTER INSERT ON account_deletions BEGIN
 DELETE FROM bonus_geo_pref WHERE user_id=NEW.user_id;
 DELETE FROM bonus_geo_evidence WHERE user_id=NEW.user_id;
 DELETE FROM bonus_phone WHERE user_id=NEW.user_id;
 UPDATE bonus_awards SET status='rejected',reason='Аккаунт удалён',updated_at=NEW.deleted_at WHERE status IN ('pending','approved') AND (user_id=NEW.user_id OR passenger_id=NEW.user_id);
 END;
 `);
}
export function createBonuses(life,{env=process.env}={}){
 const {get,all,run,tx,clock,audit}=life;
 const cfg=()=>{const c=get('SELECT * FROM bonus_campaign WHERE id=1');return {...c,routes:JSON.parse(c.routes)}};
 const active=c=>c.enabled===1&&clock()>=c.start_at&&clock()<c.end_at;
 const routesMatch=(c,r)=>c.routes.some(([a,b])=>(norm(a)===norm(r.origin)&&norm(b)===norm(r.destination))||(norm(b)===norm(r.origin)&&norm(a)===norm(r.destination)));
 const phone=id=>get('SELECT * FROM bonus_phone WHERE user_id=?',id);
 const pref=id=>get('SELECT * FROM bonus_geo_pref WHERE user_id=?',id);
 const verified=id=>!!phone(id);
 // Membership follows the authenticated MAX link, including links predating this release.
 const members=" FROM mini_accounts m JOIN users u ON u.id=m.user_id WHERE m.provider='max' AND u.blocked_at IS NULL AND NOT EXISTS(SELECT 1 FROM account_deletions z WHERE z.user_id=m.user_id)";
 const member=id=>get('SELECT m.external'+members+' AND m.user_id=?',id);
 function awardKey(id){
  const max=member(id);
  if(!max||!keyReady())return null;
  // Preserve historical limits even if a legacy client later supplies a contact.
  const prior=get('SELECT user_key k FROM bonus_awards WHERE user_id=? LIMIT 1',id)
   ||get('SELECT passenger_key k FROM bonus_awards WHERE passenger_id=? LIMIT 1',id);
  return prior?.k||phone(id)?.phone_key||createHmac('sha256',env.BONUS_PHONE_HMAC_KEY).update('po-puti:max:v1:'+max.external).digest('hex');
 }
 const fingerprint=()=>env.BONUS_PHONE_HMAC_KEY?.length>=32?createHmac('sha256',env.BONUS_PHONE_HMAC_KEY).update('po-puti:bonus-key-check:v1').digest('hex'):null;
 const keyReady=()=>{const f=fingerprint(),guard=get('SELECT fingerprint FROM bonus_key_guard WHERE id=1');return !!f&&(!guard||guard.fingerprint===f)};
 const totals=()=>get("SELECT COALESCE(SUM(CASE WHEN status IN ('pending','approved','paid') THEN amount ELSE 0 END),0) reserved,COALESCE(SUM(CASE WHEN status='paid' THEN amount ELSE 0 END),0) paid FROM bonus_awards");
 const personal=(key,kind)=>get("SELECT COALESCE(SUM(amount),0) total FROM bonus_awards WHERE user_key=? AND status IN ('pending','approved','paid')"+(kind?" AND kind=?":""),...(kind?[key,kind]:[key])).total;
 const publicConfig=c=>({active:active(c),driver:c.driver,passenger:c.passenger,driverCap:c.driver_cap,userCap:c.user_cap,routes:c.routes,startAt:c.start_at,endAt:c.end_at,driverText:c.driver_text,passengerText:c.passenger_text});
 const confirmed=(ride,user)=>get("SELECT 1 FROM ride_confirmations WHERE ride_id=? AND user_id=? AND answer='yes'",ride,user);
 const accepted=(ride,user)=>get("SELECT 1 FROM requests WHERE ride_id=? AND user_id=? AND status='accepted'",ride,user);
 function register(actor,data){
  if(data.consent!==true)throw fail('Требуется согласие на участие в бонусной программе');
  const ext=get("SELECT external FROM mini_accounts WHERE provider='max' AND user_id=?",actor.id)?.external;
  const number=verifyMaxContact(data,ext,env.MAX_BOT_TOKEN,clock());
  if(!number)throw fail('Номер должен быть подтверждён через MAX',403);
  // A persistent secret is required: do not fall back to the mutable bot token.
  if(!keyReady())throw fail('Подтверждение телефона пока недоступно: требуется корректный ключ',503);
  const canonical=/^8\d{10}$/.test(number)?'7'+number.slice(1):number;
  const key=createHmac('sha256',env.BONUS_PHONE_HMAC_KEY).update('po-puti:bonus-phone:v1:'+canonical).digest('hex');
  return tx(()=>{
   if(!keyReady())throw fail('Ключ проверки номера изменился',503);
   run('INSERT OR IGNORE INTO bonus_key_guard VALUES(1,?)',fingerprint());
   run('DELETE FROM bonus_contact_used WHERE expires<?',clock());
   if(get('SELECT 1 FROM bonus_contact_used WHERE hash=?',data.hash.toLowerCase()))throw fail('Запрос уже использован',409);
   const p=phone(actor.id);if(p&&p.phone_key!==key)throw fail('Смена бонусного номера только после проверки администратором',409);
   if(get('SELECT 1 FROM bonus_phone WHERE phone_key=? AND user_id<>?',key,actor.id)||get('SELECT 1 FROM bonus_awards WHERE (user_key=? AND user_id<>?) OR (passenger_key=? AND passenger_id<>?)',key,actor.id,key,actor.id))throw fail('Номер уже участвовал в бонусной программе',409);
   run('INSERT OR IGNORE INTO bonus_phone VALUES(?,?,?,?)',actor.id,key,clock(),'max');
   run('INSERT INTO bonus_contact_used VALUES(?,?)',data.hash.toLowerCase(),clock()+6*60000);
   return {ok:true,verified:true};
  });
 }
 function geo(actor,data){
  if(data.consent===false){return tx(()=>{run('DELETE FROM bonus_geo_evidence WHERE user_id=?',actor.id);run("INSERT INTO bonus_geo_pref VALUES(?,0,'',?) ON CONFLICT(user_id) DO UPDATE SET consent=0,city='',updated_at=excluded.updated_at",actor.id,clock());return {ok:true,city:''}})}
  if(data.consent!==true)throw fail('Геолокация требует согласия');
  const {latitude:lat,longitude:lon,accuracy}=data;
  if(!Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lon)||Math.abs(lon)>180||!Number.isFinite(accuracy)||accuracy<0||accuracy>100000)throw fail('Некорректная геолокация');
  const best=nearest(lat,lon),city=best.meters<=35000&&accuracy<=10000?best.city:'';
  return tx(()=>{
   const c=cfg();
   if(data.rideId){
    const r=get('SELECT * FROM rides WHERE id=?',String(data.rideId));
    if(!r||pref(actor.id)?.consent!==1||!active(c)||!member(actor.id)||!routesMatch(c,r)||r.cancelled||r.moderation_blocked||!(r.driver_id===actor.id||accepted(r.id,actor.id)))throw fail('Поездка не участвует в акции',403);
    if(!r.departure_at||!r.estimated_arrival_at)return {ok:true,city,recorded:false};
    const t=clock();
    const phase=Math.abs(t-r.departure_at)<=HOUR?'departure':Math.abs(t-r.estimated_arrival_at)<=2*HOUR?'arrival':'';
    const target=cities.filter(([name])=>norm(name)===norm(phase==='departure'?r.origin:r.destination)).map(([,point])=>point).sort((a,b)=>distance([lat,lon],a)-distance([lat,lon],b))[0];
    if(phase&&target&&accuracy<=5000){run('INSERT OR IGNORE INTO bonus_geo_evidence VALUES(?,?,?,?,?,?)',r.id,actor.id,phase,t,Math.round(accuracy),Math.round(distance([lat,lon],target)));return {ok:true,city,recorded:true}}
    return {ok:true,city,recorded:false};
   }
   run('INSERT INTO bonus_geo_pref VALUES(?,1,?,?) ON CONFLICT(user_id) DO UPDATE SET consent=1,city=excluded.city,updated_at=excluded.updated_at',actor.id,city,clock());
   return {ok:true,city};
  });
 }
 function calculate(c,ride,passenger,preview=false){
  const pp=awardKey(passenger),dp=awardKey(ride.driver_id);if(!pp||!dp||pp===dp)return 'Проверьте привязку MAX и ключ акции';
  if(get('SELECT 1 FROM bonus_awards WHERE passenger_key=?',pp))return 'Бонус за этого пассажира уже рассматривался';
  // First actual journey: an earlier completed mutual confirmation disqualifies a new-passenger award.
  if(get(`SELECT 1 FROM requests b JOIN rides r ON r.id=b.ride_id
   JOIN ride_confirmations p ON p.ride_id=r.id AND p.user_id=b.user_id AND p.answer='yes'
   JOIN ride_confirmations d ON d.ride_id=r.id AND d.user_id=r.driver_id AND d.answer='yes'
   WHERE b.user_id=? AND b.status='accepted' AND r.cancelled=0 AND r.outcome='completed' AND r.moderation_blocked=0 AND
   (r.departure_at<? OR (r.departure_at=? AND r.id<?) OR (r.departure_at IS NULL AND r.date<=?)) AND r.id<>? LIMIT 1`,passenger,ride.departure_at,ride.departure_at,ride.id,ride.date,ride.id))return 'У пассажира уже была подтверждённая поездка';
  const evidence=all('SELECT * FROM bonus_geo_evidence WHERE ride_id=? AND user_id IN (?,?)',ride.id,ride.driver_id,passenger);
  const durationOk=[ride.driver_id,passenger].every(id=>{const from=evidence.find(e=>e.user_id===id&&e.phase==='departure'),to=evidence.find(e=>e.user_id===id&&e.phase==='arrival');return from&&to&&to.received_at-from.received_at>=Math.max(20*60000,(ride.estimated_arrival_at-ride.departure_at)*0.45)});
  const matched=evidence.length===4&&durationOk&&evidence.every(e=>e.city_distance<=30000&&e.accuracy<=1000);
  const repeat=get("SELECT 1 FROM requests b JOIN rides r ON r.id=b.ride_id WHERE b.user_id=? AND r.driver_id=? AND b.ride_id<>? AND b.status='accepted' LIMIT 1",passenger,ride.driver_id,ride.id);
  const note=(matched?'Две точки каждого участника совпадают с маршрутом; геолокация не доказывает поездку.':'Недостаточно или не совпадают данные геолокации.')+(repeat?' Есть повторные бронирования этой пары.':'');
  const candidates=[['passenger',passenger,pp,c.passenger],['driver',ride.driver_id,dp,c.driver]].filter(([kind,id,key,amount])=>amount>0&&personal(key)+amount<=c.user_cap&&(kind!=='driver'||personal(key,'driver')+amount<=c.driver_cap));
  if(!candidates.length)return 'Достигнут лимит или сумма бонуса равна нулю';
  if(totals().reserved+candidates.reduce((n,x)=>n+x[3],0)>c.budget)return 'Недостаточно бюджета';
  if(preview)return 'Ожидает расчёта';
  run('INSERT OR IGNORE INTO bonus_key_guard VALUES(1,?)',fingerprint());
  for(const [kind,id,key,amount] of candidates)run('INSERT INTO bonus_awards VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',randomUUID(),ride.id,id,passenger,pp,key,kind,amount,'pending',note,clock(),clock());
 }
 // Read-only review list. A missing phone must never hide a ride or reserve money.
 function review(c){
  const now=clock();
  const result=[];
  const rows=all(`SELECT r.id,r.origin,r.destination,r.driver_id,r.departure_at,r.estimated_arrival_at,
   r.date,r.outcome,r.cancelled,r.moderation_blocked,b.user_id passenger,
   dp.user_id driverMax,pp.user_id passengerMax,d.answer driverAnswer,p.answer passengerAnswer,
   du.blocked_at driverBlock,pu.blocked_at passengerBlock
   FROM rides r LEFT JOIN requests b ON b.ride_id=r.id AND b.status='accepted'
   LEFT JOIN users du ON du.id=r.driver_id LEFT JOIN users pu ON pu.id=b.user_id
   LEFT JOIN mini_accounts dp ON dp.user_id=r.driver_id AND dp.provider='max'
   LEFT JOIN mini_accounts pp ON pp.user_id=b.user_id AND pp.provider='max'
   LEFT JOIN ride_confirmations d ON d.ride_id=r.id AND d.user_id=r.driver_id
   LEFT JOIN ride_confirmations p ON p.ride_id=r.id AND p.user_id=b.user_id
   WHERE r.departure_at>=? AND r.departure_at<? ORDER BY r.departure_at DESC,r.id,b.user_id`,c.start_at,c.end_at);
  for(const r of rows){
   if(!routesMatch(c,r))continue;
   const reasons=[];
   if(r.cancelled)reasons.push('Отменена');
   if(r.moderation_blocked||r.driverBlock!=null||r.passengerBlock!=null)reasons.push('Блокировка');
   if(!r.passenger)reasons.push('Нет принятой брони');
   if(!r.driverMax)reasons.push('Водитель без профиля MAX');
   if(r.passenger&&!r.passengerMax)reasons.push('Пассажир без профиля MAX');
   if(r.departure_at>now)reasons.push('Предстоящая поездка');
   else if(r.passenger&&!r.cancelled){
    if(r.driverAnswer!=='yes'||r.passengerAnswer!=='yes')reasons.push('Нет подтверждения поездки от обоих участников');
    if(r.outcome!=='completed')reasons.push('Поездка не подтверждена системой');
    if(!r.estimated_arrival_at)reasons.push('Не определено время прибытия');
    else if(r.estimated_arrival_at>now)reasons.push('Ожидается прибытие');
   }
   const awards=r.passenger?all('SELECT kind,status FROM bonus_awards WHERE ride_id=? AND passenger_id=?',r.id,r.passenger):[];
   if(!awards.length){
    if(!active(c))reasons.push('Акция неактивна');
    if(r.departure_at<c.enabled_at)reasons.push('Выезд до включения акции');
    if(!reasons.length)reasons.push(calculate(c,r,r.passenger,true));
   }
   const manual=!!(r.passenger&&!r.cancelled&&!awards.length&&r.departure_at<=now&&
    (!r.driverMax||!r.passengerMax||!r.estimated_arrival_at||r.outcome==='disputed'));
   result.push({rideId:r.id,origin:r.origin,destination:r.destination,departure:r.departure_at,
    driverId:r.driver_id,passengerId:r.passenger,manual,reasons,awards});
  }
  return result;
 }
 function scan(){
  const c=cfg();if(!active(c))return;
  return tx(()=>{
   // Reserve only in one transaction, using mutual confirmations, not client declarations.
   const found=all(`SELECT r.*,b.user_id passenger FROM rides r JOIN requests b ON b.ride_id=r.id AND b.status='accepted'
    JOIN mini_accounts pp ON pp.user_id=b.user_id AND pp.provider='max' JOIN mini_accounts dp ON dp.user_id=r.driver_id AND dp.provider='max'
    JOIN ride_confirmations p ON p.ride_id=r.id AND p.user_id=b.user_id AND p.answer='yes'
    JOIN ride_confirmations d ON d.ride_id=r.id AND d.user_id=r.driver_id AND d.answer='yes'
    WHERE r.outcome='completed' AND r.cancelled=0 AND r.moderation_blocked=0 AND r.departure_at>=? AND r.departure_at<? AND r.estimated_arrival_at IS NOT NULL AND r.estimated_arrival_at<=?
    AND NOT EXISTS(SELECT 1 FROM bonus_awards a WHERE a.passenger_id=b.user_id)
    AND NOT EXISTS(SELECT 1 FROM users u WHERE u.id IN(r.driver_id,b.user_id) AND u.blocked_at IS NOT NULL)
    ORDER BY r.departure_at,r.id`,Math.max(c.enabled_at,c.start_at),c.end_at,clock());
   for(const r of found)if(routesMatch(c,r))calculate(c,r,r.passenger);
  });
 }
 function validAward(a){const r=get('SELECT * FROM rides WHERE id=?',a.ride_id);return !!r&&r.outcome==='completed'&&!r.cancelled&&!r.moderation_blocked&&accepted(r.id,a.passenger_id)&&confirmed(r.id,r.driver_id)&&confirmed(r.id,a.passenger_id)&&!get('SELECT 1 FROM users WHERE id IN (?,?) AND blocked_at IS NOT NULL',r.driver_id,a.passenger_id)&&!get('SELECT 1 FROM account_deletions WHERE user_id IN (?,?)',r.driver_id,a.passenger_id)}
 const cleanAward=a=>({id:a.id,rideId:a.ride_id,kind:a.kind,amount:a.amount,status:a.status,reason:a.reason,createdAt:a.created_at});
 function dashboard(actor){const c=cfg(),p=pref(actor.id);return {campaign:publicConfig(c),verified:verified(actor.id),participant:!!member(actor.id),geo:{consent:p?p.consent===1:null,city:p?.city||''},totals:Object.fromEntries(all('SELECT status,SUM(amount) total FROM bonus_awards WHERE user_id=? GROUP BY status',actor.id).map(x=>[x.status,x.total])),items:all('SELECT * FROM bonus_awards WHERE user_id=? ORDER BY created_at DESC LIMIT 200',actor.id).map(cleanAward)}}
 function adminConfig(actor,data){
  return tx(()=>{
   const old=cfg(),c={...old};
   for(const k of ['driver','passenger','driver_cap','user_cap','budget','start_at','end_at'])if(Object.hasOwn(data,k)){if(!integer(data[k],0,k.endsWith('_at')?8640000000000000:10000000))throw fail('Неверные параметры акции');c[k]=data[k]}
   if(!c.budget||!c.user_cap||c.driver>c.driver_cap||c.driver_cap>c.user_cap||c.passenger>c.user_cap||c.end_at&&c.start_at>=c.end_at||c.budget<totals().reserved)throw fail('Проверьте бюджет, лимиты и срок');
   if(Object.hasOwn(data,'routes')){if(!Array.isArray(data.routes)||!data.routes.length||data.routes.length>30||data.routes.some(r=>!Array.isArray(r)||r.length!==2||r.some(n=>typeof n!=='string'||!n.trim()||n.length>100)||norm(r[0])===norm(r[1])))throw fail('Некорректные маршруты');c.routes=data.routes.map(r=>r.map(s=>s.trim()))}
   for(const k of ['driver_text','passenger_text'])if(Object.hasOwn(data,k)){if(typeof data[k]!=='string'||data[k].length>300||!data[k].trim())throw fail('Некорректный рекламный текст');c[k]=data[k].trim()}
   if(Object.hasOwn(data,'enabled')){if(typeof data.enabled!=='boolean')throw fail('Некорректное состояние');c.enabled=Number(data.enabled)}
   if(c.enabled&&(!c.end_at||c.end_at<=clock()||!keyReady()||!env.MAX_BOT_TOKEN))throw fail('До включения задайте срок и настройте ключи MAX и акции',409);
   if(c.enabled&&!old.enabled)c.enabled_at=clock();
   run('UPDATE bonus_campaign SET enabled=?,enabled_at=?,start_at=?,end_at=?,driver=?,passenger=?,driver_cap=?,user_cap=?,budget=?,routes=?,driver_text=?,passenger_text=? WHERE id=1',c.enabled,c.enabled_at,c.start_at,c.end_at,c.driver,c.passenger,c.driver_cap,c.user_cap,c.budget,JSON.stringify(c.routes),c.driver_text,c.passenger_text);
   audit(actor,'bonus_campaign','1','update',old,c,data.reason);return {ok:true,campaign:c};
  });
 }
 function adminDecision(actor,id,data){
  return tx(()=>{
   const a=get('SELECT * FROM bonus_awards WHERE id=?',id);if(!a)throw fail('Начисление не найдено',404);
   const target={approve:'approved',reject:'rejected',paid:'paid'}[data.action];
   if(!target)throw fail('Неизвестное действие');
   if(target===a.status)return {ok:true,repeated:true};
   if(a.status==='paid'||a.status==='rejected'||target==='approved'&&a.status!=='pending'||target==='paid'&&a.status!=='approved')throw fail('Недопустимый переход',409);
   if(target!=='rejected'&&!validAward(a))throw fail('Поездка более не соответствует условиям акции',409);
   if(typeof data.reason!=='string'||!data.reason.trim()||data.reason.length>500)throw fail('Укажите основание');
   run('UPDATE bonus_awards SET status=?,reason=?,updated_at=? WHERE id=?',target,data.reason.trim(),clock(),id);
   audit(actor,'bonus_award',id,target,{status:a.status},{status:target,amount:a.amount},data.reason);return {ok:true};
  });
 }
 function handle(actor,path,method,data){
  if(path==='/api/bonus'&&method==='GET')return dashboard(actor);
  if(path==='/api/bonus/phone'&&method==='POST')return register(actor,data);
  if(path==='/api/bonus/location'&&method==='POST')return geo(actor,data);
  if(actor.role!=='admin')throw fail('Нет прав администратора',403);
  if(path==='/api/admin/bonus'&&method==='GET'){const c=cfg(),sum=totals();return {campaign:c,review:review(c),totals:{...sum,remaining:c.budget-sum.reserved},participants:all('SELECT m.user_id,u.name,u.username'+members+' ORDER BY u.created DESC,u.id LIMIT 200'),participantCount:get('SELECT COUNT(*) n'+members).n,items:all('SELECT * FROM bonus_awards ORDER BY created_at DESC LIMIT 200').map(a=>({...cleanAward(a),userId:a.user_id,passengerId:a.passenger_id,evidence:all('SELECT user_id,phase,received_at,accuracy,city_distance FROM bonus_geo_evidence WHERE ride_id=? AND user_id IN (?,?)',a.ride_id,get('SELECT driver_id FROM rides WHERE id=?',a.ride_id).driver_id,a.passenger_id)}))}}
  if(path==='/api/admin/bonus'&&method==='POST')return adminConfig(actor,data);
  const match=path.match(/^\/api\/admin\/bonus\/([a-f0-9-]+)$/);
  if(match&&method==='POST')return adminDecision(actor,match[1],data);
  throw fail('Маршрут не найден',404);
 }
 function cleanup(){run('DELETE FROM bonus_geo_evidence WHERE received_at<?',clock()-30*DAY)}
 return {handle,scan,cleanup,publicConfig:()=>publicConfig(cfg())};
}
