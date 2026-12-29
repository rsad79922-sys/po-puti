import {createHash,createHmac} from 'node:crypto';
import {fail} from './lifecycle.mjs';

// Separate, opt-in ledger. No link to users, bot identities, messages or awards.
export const VK_MEMBERSHIP_RETENTION_DAYS=90;
const retentionMs=VK_MEMBERSHIP_RETENTION_DAYS*86400000,cleanupIntervalMs=3600000;
export const vkMembershipEnabled=env=>env.VK_MEMBERSHIP_ENABLED==='1'&&typeof env.VK_MEMBERSHIP_HMAC_KEY==='string'&&env.VK_MEMBERSHIP_HMAC_KEY.length>=32;

export function migrateVkMembership(db){
 db.exec(`CREATE TABLE IF NOT EXISTS vk_membership_events(
  group_id TEXT NOT NULL,event_key TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('join','leave')),received_at INTEGER NOT NULL,
  PRIMARY KEY(group_id,event_key));
 CREATE TABLE IF NOT EXISTS vk_membership_members(
  group_id TEXT NOT NULL,member_key TEXT NOT NULL,joined INTEGER NOT NULL CHECK(joined IN (0,1)),received_at INTEGER NOT NULL,
  PRIMARY KEY(group_id,member_key));
 CREATE INDEX IF NOT EXISTS vk_membership_events_received ON vk_membership_events(received_at);
 CREATE INDEX IF NOT EXISTS vk_membership_members_received ON vk_membership_members(received_at);
 CREATE TABLE IF NOT EXISTS vk_membership_key_guard(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);`);
}

// Called only after decodeBotUpdate verifies the existing callback secret and group.
export function createVkMembership(life,env=process.env){
 const {get,run,tx,clock}=life,group=String(env.VK_GROUP_ID||''),enabled=vkMembershipEnabled(env);
 const key=env.VK_MEMBERSHIP_HMAC_KEY||'';let cleanupTimer=null;
 function cleanup(){
  const cutoff=clock()-retentionMs;
  return tx(()=>{
   const events=run('DELETE FROM vk_membership_events WHERE received_at<=?',cutoff).changes;
   const members=run('DELETE FROM vk_membership_members WHERE received_at<=?',cutoff).changes;
   return {events,members};
  });
 }
 function safeCleanup(){try{cleanup();}catch{console.error('[vk-membership] cleanup failed; will retry');}}
 function start(){if(cleanupTimer)return;safeCleanup();cleanupTimer=setInterval(safeCleanup,cleanupIntervalMs);cleanupTimer.unref();}
 function stop(){if(cleanupTimer)clearInterval(cleanupTimer);cleanupTimer=null;}
 const digest=(kind,value)=>createHmac('sha256',key).update(JSON.stringify(['po-puti:vk-membership:v1',group,kind,value])).digest('hex');
 const fingerprint=()=>createHash('sha256').update('po-puti:vk-membership:v1:'+key).digest('hex');
 function record(event){
  if(!enabled)return;
  return tx(()=>{
   run('INSERT OR IGNORE INTO vk_membership_key_guard(id,fingerprint) VALUES(1,?)',fingerprint());
   if(get('SELECT fingerprint FROM vk_membership_key_guard WHERE id=1').fingerprint!==fingerprint())
    throw fail('Ключ учёта ВКонтакте изменён; требуется безопасная миграция',503);
   const at=clock();
   if(!run('INSERT OR IGNORE INTO vk_membership_events VALUES(?,?,?,?)',group,digest('event',event.key),event.membership,at).changes)return;
   run('INSERT INTO vk_membership_members VALUES(?,?,?,?) ON CONFLICT(group_id,member_key) DO UPDATE SET joined=excluded.joined,received_at=excluded.received_at',
    group,digest('member',event.externalId),Number(event.membership==='join'),at);
  });
 }
 function summary(){
  const m=get('SELECT count(*) observed,COALESCE(sum(joined),0) lastObservedJoined FROM vk_membership_members WHERE group_id=? AND received_at>?',group,clock()-retentionMs);
  const e=get("SELECT COALESCE(sum(kind='join'),0) joinEvents,COALESCE(sum(kind='leave'),0) leaveEvents,max(received_at) lastReceivedAt FROM vk_membership_events WHERE group_id=? AND received_at>?",group,clock()-retentionMs);
  return {enabled,retentionDays:VK_MEMBERSHIP_RETENTION_DAYS,...m,...e,coverage:'callback_observed_only'};
 }
 return {record,summary,cleanup,start,stop};
}
