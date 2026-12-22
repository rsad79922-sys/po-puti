import {backup,DatabaseSync} from 'node:sqlite';
import {mkdir,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {fail} from './lifecycle.mjs';

export const AD_CONTEXTS=['web','android','telegram','max','vk'];
export const AD_PLACEMENTS=['search','results'];
export const AD_CONSENT_VERSION='advertising-v2';
const providers=['none','direct','yandex','vk'];
const rows=(db,sql,...args)=>db.prepare(sql).all(...args);
const one=(db,sql,...args)=>db.prepare(sql).get(...args);
const run=(db,sql,...args)=>db.prepare(sql).run(...args);
const text=(value,max,label,required=false)=>{
 if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)||required&&!value.trim())throw fail('Проверьте поле «'+label+'»');
 return value.trim();
};
function origin(value,site){
 if(!value)return '';
 try{const u=new URL(value);if(u.protocol==='https:'&&u.origin===value&&!u.username&&!u.password&&u.origin!==site&&!/^(?:localhost|127\.|0\.|\[|10\.|192\.168\.)/i.test(u.hostname))return u.origin;}catch{}
 throw fail('Для сетевой веб-рекламы нужен отдельный HTTPS origin без пути и пароля');
}
function reason(data){return text(data.reason,1000,'Основание',true)}
function defaults(env){
 const ready=env.ADS_ENABLED==='true'&&env.ADS_TERMS_CONFIRMED==='true'&&env.PRIVACY_POLICY_APPROVED==='true';
 return {enabled:ready,test:env.ADS_TEST_MODE!=='false',policyApproved:ready,terms:{yandex:ready,vk:false},frameOrigin:'',
  rules:AD_CONTEXTS.flatMap(context=>AD_PLACEMENTS.map(placement=>({context,placement,provider:ready&&['web','android'].includes(context)?'yandex':'none',fallback:false,platformApproved:ready&&['web','android'].includes(context),
   blockId:String(env['ADS_'+(context==='android'?'ANDROID':'WEB')+'_'+placement.toUpperCase()+'_ID']||''),clientId:'',slotId:''})))};
}
export async function migrateAdvertising(db,dir,env=process.env){
 if(one(db,"SELECT 1 FROM sqlite_master WHERE name='advertising_schema'")){
  if(one(db,'SELECT max(version) version FROM advertising_schema').version!==1)throw Error('Unsupported advertising schema');return;
 }
 const folder=join(dir,'migration-backups');await mkdir(folder,{recursive:true,mode:0o700});
 const path=join(folder,'before-advertising-'+randomUUID()+'.sqlite');await backup(db,path);await chmod(path,0o600);
 const copy=new DatabaseSync(path,{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Advertising backup integrity failed')}finally{copy.close()}
 db.exec('BEGIN IMMEDIATE');try{
  db.exec(`CREATE TABLE advertising_schema(version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL,backup_path TEXT NOT NULL);
   CREATE TABLE advertising_settings(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL,revision INTEGER NOT NULL,updated_at INTEGER NOT NULL);
   CREATE TABLE advertising_campaigns(id TEXT PRIMARY KEY,body TEXT NOT NULL,revision INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
   CREATE TABLE advertising_tickets(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),campaign_id TEXT NOT NULL REFERENCES advertising_campaigns(id),campaign_revision INTEGER NOT NULL,config_revision INTEGER NOT NULL,context TEXT NOT NULL,placement TEXT NOT NULL,expires INTEGER NOT NULL,impression INTEGER NOT NULL DEFAULT 0,clicked INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX ix_ad_tickets_expiry ON advertising_tickets(expires);
   CREATE INDEX ix_ad_tickets_user ON advertising_tickets(user_id,campaign_id,expires);
   CREATE TABLE advertising_daily(day TEXT NOT NULL,campaign_id TEXT NOT NULL REFERENCES advertising_campaigns(id),context TEXT NOT NULL,placement TEXT NOT NULL,impressions INTEGER NOT NULL DEFAULT 0,clicks INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(day,campaign_id,context,placement));
   CREATE TRIGGER advertising_erasure AFTER INSERT ON account_deletions BEGIN DELETE FROM advertising_tickets WHERE user_id=NEW.user_id; END;`);
  run(db,'INSERT INTO advertising_settings VALUES(1,?,1,?)',JSON.stringify(defaults(env)),Date.now());
  run(db,'INSERT INTO advertising_schema VALUES(1,?,?)',Date.now(),path);db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error}
}

export function createAdvertising({db,audit,storePhoto,env=process.env,clock=Date.now}){
 const site=env.PUBLIC_ORIGIN||'https://vputipoputka.ru';
 const settings=()=>{const r=one(db,'SELECT * FROM advertising_settings WHERE id=1');return {...JSON.parse(r.body),revision:r.revision}};
 const campaign=r=>({...JSON.parse(r.body),id:r.id,revision:r.revision,createdAt:r.created_at,updatedAt:r.updated_at});
 const campaigns=()=>rows(db,'SELECT * FROM advertising_campaigns ORDER BY created_at DESC LIMIT 200').map(campaign);
 const enabled=s=>s.enabled&&s.policyApproved&&!!env.PRIVACY_OPERATOR?.trim()&&!!env.PRIVACY_CONTACT?.trim()&&env.ADS_FORCE_DISABLED!=='true';
 function ready(s,r){
  if(r.provider==='none')return false;if(r.provider==='direct')return true;
  if(!s.terms[r.provider]||!r.platformApproved)return false;
  if(r.context==='android')return r.provider==='yandex'?!!r.blockId:!!r.slotId;
  if(r.context==='vk'&&r.provider==='vk')return r.placement==='search';
  return !!s.frameOrigin&&(r.provider==='yandex'?!!r.blockId:!!r.clientId&&!!r.slotId);
 }
 function config(actor){
  const s=settings(),on=enabled(s)&&actor?.role!=='admin';
  const legacy=on&&s.terms.yandex&&s.rules.some(r=>['web','android'].includes(r.context)&&r.provider==='yandex'&&r.blockId&&r.platformApproved);
  const legacySlots=context=>AD_PLACEMENTS.map(name=>({name,id:legacy?s.rules.find(r=>r.context===context&&r.placement===name&&r.provider==='yandex')?.blockId||'':''}));
  return {enabled:legacy,test:legacy?s.test:false,web:legacySlots('web'),android:legacySlots('android'),integration:{version:2,enabled:on,test:s.test,revision:s.revision,consentVersion:AD_CONSENT_VERSION,
   contexts:AD_CONTEXTS,placements:AD_PLACEMENTS,frameOrigin:s.frameOrigin}};
 }
 function status(actor){const s=settings();return {revision:s.revision,enabled:actor.role!=='admin'&&enabled(s)&&consent(actor)}}
 function validateSettings(data){
  for(const key of ['enabled','test','policyApproved'])if(typeof data[key]!=='boolean')throw fail('Проверьте переключатели рекламы');
  if(!data.terms||['yandex','vk'].some(k=>typeof data.terms[k]!=='boolean')||!Array.isArray(data.rules)||data.rules.length!==AD_CONTEXTS.length*2)throw fail('Нужны настройки всех рекламных мест');
  const seen=new Set(),rules=data.rules.map(r=>{
   if(!AD_CONTEXTS.includes(r.context)||!AD_PLACEMENTS.includes(r.placement)||!providers.includes(r.provider)||typeof r.fallback!=='boolean'||typeof r.platformApproved!=='boolean')throw fail('Неверное рекламное место');
   const key=r.context+':'+r.placement;if(seen.has(key))throw fail('Повтор рекламного места');seen.add(key);
   const blockId=text(r.blockId||'',100,'ID Яндекса'),clientId=text(r.clientId||'',100,'client ID VK'),slotId=text(r.slotId||'',20,'slot ID VK');
   if(blockId&&!/^[A-Za-z0-9_-]+$/.test(blockId)||clientId&&!/^ad-\d{1,20}$/.test(clientId)||slotId&&!/^[1-9]\d{0,8}$/.test(slotId))throw fail('Рекламные ID не должны содержать HTML или код');
   if(r.provider==='vk'&&r.context==='vk'&&r.placement!=='search')throw fail('VK Mini Apps поддерживает один платформенный баннер: используйте место «Поиск»');
   return {context:r.context,placement:r.placement,provider:r.provider,fallback:r.fallback,platformApproved:r.platformApproved,blockId,clientId,slotId};
  });
  return {enabled:data.enabled,test:data.test,policyApproved:data.policyApproved,terms:{yandex:data.terms.yandex,vk:data.terms.vk},frameOrigin:origin(data.frameOrigin||'',site),rules};
 }
 function summary(){
  const s=settings();return {settings:s,contexts:AD_CONTEXTS,placements:AD_PLACEMENTS,campaigns:campaigns(),readiness:s.rules.map(r=>({context:r.context,placement:r.placement,ready:enabled(s)&&ready(s,r),provider:r.provider})),
   operatorConfigured:!!env.PRIVACY_OPERATOR?.trim()&&!!env.PRIVACY_CONTACT?.trim(),forcedOff:env.ADS_FORCE_DISABLED==='true',
   metrics:rows(db,'SELECT * FROM advertising_daily ORDER BY day DESC LIMIT 200')};
 }
 function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(error){db.exec('ROLLBACK');throw error}}
 function saveSettings(actor,data){
  const why=reason(data),next=validateSettings(data);return transaction(()=>{const old=settings();if(old.revision!==data.revision)throw fail('Настройки уже изменились. Обновите страницу.',409);
   run(db,'UPDATE advertising_settings SET body=?,revision=revision+1,updated_at=? WHERE id=1',JSON.stringify(next),clock());audit(actor,'advertising','settings','update',old,next,why);return summary();});
 }
 async function saveCampaign(actor,data){
  const why=reason(data),id=data.id||randomUUID(),previous=data.id?one(db,'SELECT * FROM advertising_campaigns WHERE id=?',data.id):null;
  if(data.id&&!previous)throw fail('Кампания не найдена',404);
  const pick=(values,allowed,label)=>{if(!Array.isArray(values)||!values.length||values.length>allowed.length||new Set(values).size!==values.length||values.some(v=>!allowed.includes(v)))throw fail('Проверьте '+label);return values};
  for(const field of ['active','labelConfirmed'])if(typeof data[field]!=='boolean')throw fail('Проверьте статус и маркировку');
  const next={name:text(data.name,80,'Название',true),title:text(data.title,100,'Заголовок',true),body:text(data.body||'',400,'Описание'),advertiser:text(data.advertiser||'',150,'Рекламодатель'),erid:text(data.erid||'',100,'erid'),labelConfirmed:data.labelConfirmed,active:data.active,
   contexts:pick(data.contexts,AD_CONTEXTS,'платформы'),placements:pick(data.placements,AD_PLACEMENTS,'места'),weight:Number(data.weight),dailyCap:Number(data.dailyCap),startsAt:data.startsAt==null?null:Number(data.startsAt),endsAt:data.endsAt==null?null:Number(data.endsAt)};
  if(!Number.isInteger(next.weight)||next.weight<1||next.weight>100||!Number.isInteger(next.dailyCap)||next.dailyCap<1||next.dailyCap>100)throw fail('Вес и частота должны быть от 1 до 100');
  if([next.startsAt,next.endsAt].some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0||v>4102444800000))||next.endsAt!==null&&(next.endsAt<=(next.startsAt||clock())))throw fail('Проверьте период показа');
  if(next.erid&&!/^[A-Za-z0-9._-]+$/.test(next.erid))throw fail('Проверьте erid');
  try{const value=text(data.targetUrl,2048,'Ссылка',true),u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||/[\u0000-\u0020\u007f\\]/.test(value))throw Error();next.targetUrl=u.href;}catch{throw fail('Ссылка объявления должна быть HTTPS без пароля')}
  if(next.active&&(!next.labelConfirmed||!next.advertiser))throw fail('Для показа подтвердите маркировку и укажите рекламодателя');
  const image=data.imageData??data.imageUrl??'';next.imageUrl=image?await storePhoto(image,512*1024,actor.id):'';
  return transaction(()=>{
   const current=one(db,'SELECT * FROM advertising_campaigns WHERE id=?',id);
   if(current&&current.revision!==data.revision||!current&&data.id)throw fail('Кампания уже изменена. Обновите страницу.',409);
   if(current)run(db,'UPDATE advertising_campaigns SET body=?,revision=revision+1,updated_at=? WHERE id=?',JSON.stringify(next),clock(),id);
   else run(db,'INSERT INTO advertising_campaigns VALUES(?,?,1,?,?)',id,JSON.stringify(next),clock(),clock());
   audit(actor,'advertising_campaign',id,current?'update':'create',current?campaign(current):null,next,why);return summary();
  });
 }
 function cleanup(){run(db,'DELETE FROM advertising_tickets WHERE id IN (SELECT id FROM advertising_tickets WHERE expires<=? LIMIT 500)',clock())}
 function consent(actor){return !!one(db,"SELECT 1 FROM privacy_consents WHERE user_id=? AND category='advertising' AND granted=1 AND version=?",actor.id,AD_CONSENT_VERSION)}
 function direct(actor,context,placement){
  const now=clock(),available=campaigns().filter(c=>c.active&&c.labelConfirmed&&c.advertiser&&c.contexts.includes(context)&&c.placements.includes(placement)&&(c.startsAt===null||c.startsAt<=now)&&(c.endsAt===null||c.endsAt>now)&&
   one(db,'SELECT count(*) n FROM advertising_tickets WHERE user_id=? AND campaign_id=? AND impression=1 AND expires>?',actor.id,c.id,now).n<c.dailyCap);
  if(!available.length)return null;
  const total=available.reduce((sum,c)=>sum+c.weight,0);let choice=createHash('sha256').update(actor.id+':'+placement+':'+Math.floor(now/60000)).digest().readUInt32BE(0)%total;
  let c=available[0];for(const candidate of available){c=candidate;choice-=c.weight;if(choice<0)break;}
  const revision=settings().revision,old=one(db,'SELECT id FROM advertising_tickets WHERE user_id=? AND campaign_id=? AND campaign_revision=? AND config_revision=? AND context=? AND placement=? AND impression=0 AND expires>? LIMIT 1',actor.id,c.id,c.revision,revision,context,placement,now);
  const ticket=old?.id||randomUUID();if(!old)run(db,'INSERT INTO advertising_tickets(id,user_id,campaign_id,campaign_revision,config_revision,context,placement,expires) VALUES(?,?,?,?,?,?,?,?)',ticket,actor.id,c.id,c.revision,revision,context,placement,now+24*3600000);
  const target=new URL(c.targetUrl);if(c.erid)target.searchParams.set('erid',c.erid);
  return {provider:'direct',placement,campaignId:c.id,title:c.title,body:c.body,imageUrl:c.imageUrl,targetUrl:target.href,advertiser:c.advertiser,erid:c.erid,ticket};
 }
 function delivery(actor,context){
  if(!AD_CONTEXTS.includes(context))throw fail('Неизвестная рекламная платформа');cleanup();const s=settings();
  if(actor.role==='admin'||!enabled(s)||!consent(actor))return {revision:s.revision,enabled:false,items:[]};
  const items=[];for(const placement of AD_PLACEMENTS){const r=s.rules.find(r=>r.context===context&&r.placement===placement);if(!ready(s,r))continue;
   if(r.provider==='direct'){const own=direct(actor,context,placement);if(own)items.push(own);continue;}
   // Test mode never contacts an advertising network, even with live IDs.
   if(s.test)continue;
   items.push({provider:r.provider,placement,blockId:r.blockId,clientId:r.clientId,slotId:r.slotId,frameOrigin:s.frameOrigin,transport:context==='android'?'native':context==='vk'&&r.provider==='vk'?'vk_bridge':'frame',fallback:r.fallback?direct(actor,context,placement):null});
  }const boundaries=campaigns().flatMap(c=>c.active?[c.startsAt,c.endsAt]:[]).filter(t=>t!==null&&t>clock());
  return {revision:s.revision,enabled:true,validUntil:Math.min(clock()+3600000,...boundaries),items};
 }
 function event(actor,data){
  if(!['impression','click'].includes(data.type)||typeof data.ticket!=='string'||data.ticket.length>100)throw fail('Неверное событие рекламы');
  if(!consent(actor))return {ok:true,recorded:false};
  return transaction(()=>{const t=one(db,'SELECT * FROM advertising_tickets WHERE id=? AND user_id=? AND expires>?',data.ticket,actor.id,clock());if(!t||!enabled(settings()))return {ok:true,recorded:false};
   const field=data.type==='impression'?'impression':'clicked';if(t[field]||data.type==='click'&&!t.impression)return {ok:true,recorded:false};
   const current=one(db,'SELECT * FROM advertising_campaigns WHERE id=?',t.campaign_id),c=current&&campaign(current);if(!c?.active||c.revision!==t.campaign_revision||settings().revision!==t.config_revision||c.startsAt!==null&&c.startsAt>clock()||c.endsAt!==null&&c.endsAt<=clock())return {ok:true,recorded:false};
   run(db,'UPDATE advertising_tickets SET '+field+'=1 WHERE id=?',t.id);const day=new Date(clock()).toISOString().slice(0,10),column=data.type==='impression'?'impressions':'clicks';
   run(db,'INSERT INTO advertising_daily(day,campaign_id,context,placement,'+column+') VALUES(?,?,?,?,1) ON CONFLICT(day,campaign_id,context,placement) DO UPDATE SET '+column+'='+column+'+1',day,t.campaign_id,t.context,t.placement);return {ok:true,recorded:true};
  });
 }
 return {config,summary,saveSettings,saveCampaign,delivery,event,status,cleanup,frameOrigin:()=>settings().frameOrigin};
}
