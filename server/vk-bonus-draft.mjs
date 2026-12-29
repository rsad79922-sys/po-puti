// VK promotion planning only. No activation flag, award table, worker or payment path.
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const DAY=86400000;
const normalized=s=>s.normalize('NFC').trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ');
const fields=['driver','passenger','budget','userCap','driverCap'];
function date(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(Date.parse(s+'T00:00:00Z')).toISOString().slice(0,10)===s;}
export function migrateVkBonusDraft(db){
 db.exec(`CREATE TABLE IF NOT EXISTS vk_bonus_draft(
 id INTEGER PRIMARY KEY CHECK(id=1), driver INTEGER NOT NULL DEFAULT 0 CHECK(driver>=0),
 passenger INTEGER NOT NULL DEFAULT 0 CHECK(passenger>=0), budget INTEGER NOT NULL DEFAULT 0 CHECK(budget>=0),
 userCap INTEGER NOT NULL DEFAULT 0 CHECK(userCap>=0), driverCap INTEGER NOT NULL DEFAULT 0 CHECK(driverCap>=0),
 startDate TEXT NOT NULL DEFAULT '', endDate TEXT NOT NULL DEFAULT '', routes TEXT NOT NULL DEFAULT '[]',
 updatedAt INTEGER NOT NULL DEFAULT 0
 ); INSERT OR IGNORE INTO vk_bonus_draft(id) VALUES(1);`);
}
export function createVkBonusDraft(life){
 const {get,all,run,tx,clock,audit}=life;
 const cfg=()=>{const {id,...c}=get('SELECT * FROM vk_bonus_draft WHERE id=1');return {...c,routes:JSON.parse(c.routes),status:'draft',active:false}};
 function validate(data){
  const allowed=new Set([...fields,'startDate','endDate','routes','reason']);
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!allowed.has(k)))throw fail('Допустимо только редактирование проекта; включение и начисления недоступны');
  const next={};
  for(const key of fields){const n=data[key];if(!Number.isSafeInteger(n)||n<0||n>10000000)throw fail('Суммы должны быть целыми неотрицательными рублями до 10 млн');next[key]=n;}
  if(data.startDate===''&&data.endDate===''){next.startDate='';next.endDate='';}
  else {if(!date(data.startDate)||!date(data.endDate)||Date.parse(data.endDate)<Date.parse(data.startDate)||Date.parse(data.endDate)-Date.parse(data.startDate)>90*DAY)throw fail('Укажите период до 91 календарного дня включительно (UTC)');next.startDate=data.startDate;next.endDate=data.endDate;}
  if(next.driverCap>next.userCap||next.driver>next.driverCap||next.passenger>next.userCap||next.userCap>next.budget)throw fail('Суммы не могут превышать соответствующие лимиты и бюджет');
  if(!Array.isArray(data.routes)||data.routes.length>50)throw fail('Укажите до 50 маршрутов');
  const seen=new Set(); next.routes=[];
  for(const pair of data.routes){
   if(!Array.isArray(pair)||pair.length!==2||pair.some(v=>typeof v!=='string'||!v.trim()||v.trim().length>100||/[\u0000-\u001f\u007f]/.test(v)))throw fail('Укажите два города для каждого маршрута');
   const [a,b]=pair.map(x=>x.trim());const key=[normalized(a),normalized(b)].sort().join('\u0000');
   if(normalized(a)===normalized(b)||seen.has(key))throw fail('Маршруты должны быть уникальными, города различаться');
   seen.add(key);next.routes.push([a,b]);
  }
  if(typeof data.reason!=='string'||!data.reason.trim()||data.reason.length>1000)throw fail('Укажите основание изменения проекта');
  return next;
 }
 function preview(c){
  const base={linkedVkAccounts:get("SELECT COUNT(*) n FROM mini_accounts m JOIN users u ON u.id=m.user_id WHERE m.provider='vk' AND u.blocked_at IS NULL AND NOT EXISTS(SELECT 1 FROM account_deletions z WHERE z.user_id=u.id)").n,
   matchingPairs:0,candidatePassengers:0,candidateDriverPairs:0,plannedDriverRewards:0,plannedPassengerRewards:0,estimatedRubles:0,limitedPairs:0,truncated:false,actualAwardedRubles:0};
  if(!c.startDate||!c.endDate||!c.routes.length)return base;
  const start=Date.parse(c.startDate+'T00:00:00Z'),end=Date.parse(c.endDate+'T00:00:00Z')+DAY;
  // Only authenticated VK bindings from mini_accounts count; group join/bot identities never qualify.
  const pairs=all(`SELECT r.id rideId,r.driver_id driver,r.origin,r.destination,r.departure_at dep,b.user_id passenger
   FROM rides r JOIN requests b ON b.ride_id=r.id AND b.status='accepted' AND b.expired_at IS NULL
   JOIN mini_accounts dv ON dv.provider='vk' AND dv.user_id=r.driver_id
   JOIN mini_accounts pv ON pv.provider='vk' AND pv.user_id=b.user_id
   JOIN users du ON du.id=r.driver_id AND du.blocked_at IS NULL
   JOIN users pu ON pu.id=b.user_id AND pu.blocked_at IS NULL
   JOIN ride_confirmations d ON d.ride_id=r.id AND d.user_id=r.driver_id AND d.answer='yes'
   JOIN ride_confirmations p ON p.ride_id=r.id AND p.user_id=b.user_id AND p.answer='yes'
   WHERE r.departure_at>=? AND r.departure_at<? AND r.estimated_arrival_at<=?
   AND r.cancelled=0 AND r.moderation_blocked=0 AND r.outcome='completed' AND r.driver_id<>b.user_id
   AND NOT EXISTS(SELECT 1 FROM account_deletions z WHERE z.user_id IN (r.driver_id,b.user_id))
   AND NOT EXISTS(SELECT 1 FROM reports z WHERE z.ride_id=r.id AND z.category='ride_fact' AND z.status='open')
   AND NOT EXISTS(SELECT 1 FROM ride_confirmations z WHERE z.ride_id=r.id AND z.answer='no')
   AND NOT EXISTS(SELECT 1 FROM rides older JOIN requests prev ON prev.ride_id=older.id AND prev.status='accepted' AND prev.user_id=b.user_id
      JOIN ride_confirmations op ON op.ride_id=older.id AND op.user_id=b.user_id AND op.answer='yes'
      JOIN ride_confirmations od ON od.ride_id=older.id AND od.user_id=older.driver_id AND od.answer='yes'
      WHERE older.outcome='completed' AND older.cancelled=0 AND older.moderation_blocked=0 AND
      (older.departure_at<r.departure_at OR (older.departure_at=r.departure_at AND older.id<r.id) OR (older.departure_at IS NULL AND older.date<=r.date)))
   ORDER BY r.departure_at,r.id,b.user_id LIMIT 10001`,start,end,clock());
  const routeMatch=p=>c.routes.some(([a,b])=>(normalized(a)===normalized(p.origin)&&normalized(b)===normalized(p.destination))||(normalized(b)===normalized(p.origin)&&normalized(a)===normalized(p.destination)));
  base.truncated=pairs.length>10000;
  const spent=new Map(),driverSpent=new Map(),passengers=new Set();
  for(const pair of pairs.slice(0,10000)){
   if(!routeMatch(pair)||passengers.has(pair.passenger))continue;
   passengers.add(pair.passenger);base.matchingPairs++;base.candidatePassengers++;base.candidateDriverPairs++;
   const rewards=[['driver',pair.driver,c.driver],['passenger',pair.passenger,c.passenger]].filter(([,id,amount])=>amount>0&&(spent.get(id)||0)+amount<=c.userCap).filter(([kind,id,amount])=>kind!=='driver'||(driverSpent.get(id)||0)+amount<=c.driverCap);
   const total=rewards.reduce((s,[,,amount])=>s+amount,0);
   if(total!==c.driver+c.passenger||base.estimatedRubles+total>c.budget){base.limitedPairs++;if(base.estimatedRubles+total>c.budget)continue;}
   for(const [kind,id,amount] of rewards){
    spent.set(id,(spent.get(id)||0)+amount);base.estimatedRubles+=amount;
    if(kind==='driver'){driverSpent.set(id,(driverSpent.get(id)||0)+amount);base.plannedDriverRewards++}else base.plannedPassengerRewards++;
   }
  }
  return base;
 }
 function handle(actor,path,method,data){
  if(actor?.role!=='admin')throw fail('Нет прав администратора',403);
  if(path!=='/api/admin/vk-bonus-draft')throw fail('Не найдено',404);
  if(method==='GET'){const draft=cfg();return {draft,preview:preview(draft)};}
  if(method==='POST'){
   const next=validate(data);tx(()=>{const old=cfg();run('UPDATE vk_bonus_draft SET driver=?,passenger=?,budget=?,userCap=?,driverCap=?,startDate=?,endDate=?,routes=?,updatedAt=? WHERE id=1',...fields.map(k=>next[k]),next.startDate,next.endDate,JSON.stringify(next.routes),clock());audit(actor,'vk_bonus_draft','1','edit_draft',old,cfg(),data.reason);});
   const draft=cfg();return {draft,preview:preview(draft)};
  }
  throw fail('Метод не поддерживается',405);
 }
 return {handle};
}
