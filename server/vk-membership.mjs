import {createHash,createHmac,randomUUID} from 'node:crypto';
import {fail} from './lifecycle.mjs';

// Membership is a separate pseudonymous ledger. A group profile has its own
// stable UUID, but no credentials, session, advertising consent or awards.
export const VK_MEMBERSHIP_RETENTION_DAYS=90;
const retentionMs=VK_MEMBERSHIP_RETENTION_DAYS*86400000,cleanupIntervalMs=3600000;
export const vkMembershipEnabled=env=>env.VK_MEMBERSHIP_ENABLED==='1'&&typeof env.VK_MEMBERSHIP_HMAC_KEY==='string'&&env.VK_MEMBERSHIP_HMAC_KEY.length>=32;
export const vkGroupProfilesEnabled=env=>vkMembershipEnabled(env)&&env.VK_GROUP_PROFILE_AUTO_ENABLED==='1'&&/^[1-9]\d{0,15}$/.test(String(env.VK_GROUP_ID||''));
const digest=(env,kind,value)=>createHmac('sha256',env.VK_MEMBERSHIP_HMAC_KEY||'').update(JSON.stringify(['po-puti:vk-membership:v1',String(env.VK_GROUP_ID||''),kind,value])).digest('hex');
const fingerprint=env=>createHash('sha256').update('po-puti:vk-membership:v1:'+(env.VK_MEMBERSHIP_HMAC_KEY||'')).digest('hex');

export function migrateVkMembership(db){
 db.exec(`CREATE TABLE IF NOT EXISTS vk_membership_events(
  group_id TEXT NOT NULL,event_key TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('join','leave')),received_at INTEGER NOT NULL,
  PRIMARY KEY(group_id,event_key));
 CREATE TABLE IF NOT EXISTS vk_membership_members(
  group_id TEXT NOT NULL,member_key TEXT NOT NULL,joined INTEGER NOT NULL CHECK(joined IN (0,1)),received_at INTEGER NOT NULL,
  PRIMARY KEY(group_id,member_key));
 CREATE INDEX IF NOT EXISTS vk_membership_events_received ON vk_membership_events(received_at);
 CREATE INDEX IF NOT EXISTS vk_membership_members_received ON vk_membership_members(received_at);
 CREATE TABLE IF NOT EXISTS vk_membership_key_guard(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS vk_group_profiles(
  group_id TEXT NOT NULL,member_key TEXT NOT NULL,profile_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,received_at INTEGER NOT NULL,activated_at INTEGER,
  PRIMARY KEY(group_id,member_key));
 CREATE INDEX IF NOT EXISTS vk_group_profiles_received ON vk_group_profiles(received_at);`);
 // Delete the now-linkable provisional record and membership row on erasure,
 // leaving only anonymous event aggregates under their previous retention.
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_deletions'").get())
  db.exec(`CREATE TRIGGER IF NOT EXISTS vk_group_profile_erasure AFTER INSERT ON account_deletions BEGIN
   DELETE FROM vk_membership_members WHERE EXISTS(SELECT 1 FROM vk_group_profiles p WHERE p.profile_id=NEW.user_id AND p.group_id=vk_membership_members.group_id AND p.member_key=vk_membership_members.member_key);
   DELETE FROM vk_group_profiles WHERE profile_id=NEW.user_id;
  END;`);
}

// Only call inside the existing mini-auth transaction after verification of a
// genuine signed VK launch, never on a name, web VK ID, or unverified user input.
export function findVkGroupProfile({get,clock,env},external){
 if(!vkGroupProfilesEnabled(env))return null;
 const guard=get('SELECT fingerprint FROM vk_membership_key_guard WHERE id=1');
 if(!guard||guard.fingerprint!==fingerprint(env))return null;
 return get('SELECT profile_id,activated_at FROM vk_group_profiles WHERE group_id=? AND member_key=? AND received_at>?',String(env.VK_GROUP_ID),digest(env,'member',external),clock()-retentionMs)||null;
}
export function activateVkGroupProfile({get,run,clock,env},external,userId){
 const p=findVkGroupProfile({get,clock,env},external);
 if(!p)return;
 run('UPDATE vk_group_profiles SET profile_id=?,activated_at=COALESCE(activated_at,?) WHERE group_id=? AND member_key=? AND profile_id=?',userId,clock(),String(env.VK_GROUP_ID),digest(env,'member',external),p.profile_id);
}

// Called only after decodeBotUpdate verifies the existing callback secret and group.
export function createVkMembership(life,env=process.env){
 const {get,run,tx,clock}=life,group=String(env.VK_GROUP_ID||''),enabled=vkMembershipEnabled(env),profilesEnabled=vkGroupProfilesEnabled(env);
 let cleanupTimer=null;
 function cleanup(){
  const cutoff=clock()-retentionMs;
  return tx(()=>{
   const events=run('DELETE FROM vk_membership_events WHERE received_at<=?',cutoff).changes;
   const members=run('DELETE FROM vk_membership_members WHERE received_at<=?',cutoff).changes;
   run('DELETE FROM vk_group_profiles WHERE received_at<=?',cutoff);
   return {events,members};
  });
 }
 function safeCleanup(){try{cleanup();}catch{console.error('[vk-membership] cleanup failed; will retry');}}
 function start(){if(cleanupTimer)return;safeCleanup();cleanupTimer=setInterval(safeCleanup,cleanupIntervalMs);cleanupTimer.unref();}
 function stop(){if(cleanupTimer)clearInterval(cleanupTimer);cleanupTimer=null;}
 function record(event){
  if(!enabled)return;
  return tx(()=>{
   run('INSERT OR IGNORE INTO vk_membership_key_guard(id,fingerprint) VALUES(1,?)',fingerprint(env));
   if(get('SELECT fingerprint FROM vk_membership_key_guard WHERE id=1').fingerprint!==fingerprint(env))
    throw fail('Ключ учёта ВКонтакте изменён; требуется безопасная миграция',503);
   const at=clock();
   if(!run('INSERT OR IGNORE INTO vk_membership_events VALUES(?,?,?,?)',group,digest(env,'event',event.key),event.membership,at).changes)return;
   const key=digest(env,'member',event.externalId);
   run('INSERT INTO vk_membership_members VALUES(?,?,?,?) ON CONFLICT(group_id,member_key) DO UPDATE SET joined=excluded.joined,received_at=excluded.received_at',
    group,key,Number(event.membership==='join'),at);
   if(profilesEnabled){
    if(event.membership==='join'){
     // For a previously authenticated and explicitly linked Mini App identity,
     // use the existing profile rather than allocating another ID.
     const linked=get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mini_accounts'")&&get("SELECT m.user_id FROM mini_accounts m JOIN privacy_consents c ON c.user_id=m.user_id AND c.category='vk_auth' AND c.granted=1 WHERE m.provider='vk' AND m.external=?",event.externalId);
     run('INSERT INTO vk_group_profiles VALUES(?,?,?,?,?,?) ON CONFLICT(group_id,member_key) DO UPDATE SET received_at=excluded.received_at, profile_id=CASE WHEN excluded.activated_at IS NOT NULL THEN excluded.profile_id ELSE vk_group_profiles.profile_id END,activated_at=COALESCE(vk_group_profiles.activated_at,excluded.activated_at)',
      group,key,linked?.user_id||randomUUID(),at,at,linked?at:null);
    }else run('UPDATE vk_group_profiles SET received_at=? WHERE group_id=? AND member_key=?',at,group,key);
   }
  });
 }
 function summary(){
  const m=get('SELECT count(*) observed,COALESCE(sum(joined),0) lastObservedJoined FROM vk_membership_members WHERE group_id=? AND received_at>?',group,clock()-retentionMs);
  const e=get("SELECT COALESCE(sum(kind='join'),0) joinEvents,COALESCE(sum(kind='leave'),0) leaveEvents,max(received_at) lastReceivedAt FROM vk_membership_events WHERE group_id=? AND received_at>?",group,clock()-retentionMs);
  const profiles=profilesEnabled?get('SELECT count(*) profilesCreated,COALESCE(sum(activated_at IS NULL),0) profilesAwaitingActivation,COALESCE(sum(activated_at IS NOT NULL),0) profilesActivated FROM vk_group_profiles WHERE group_id=? AND received_at>?',group,clock()-retentionMs):{};
  return {enabled,retentionDays:VK_MEMBERSHIP_RETENTION_DAYS,...m,...e,coverage:'callback_observed_only',...(profilesEnabled?{profilesEnabled:true,...profiles}:{})};
 }
 return {record,summary,cleanup,start,stop};
}
