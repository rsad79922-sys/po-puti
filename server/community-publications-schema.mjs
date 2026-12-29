import {backup,DatabaseSync} from 'node:sqlite';
import {mkdir,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

export async function migrateCommunityPublications(db,dataDir){
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='community_publications_schema'").get()){
  if(db.prepare('SELECT max(version) v FROM community_publications_schema').get().v!==1)throw Error('Unsupported community publication schema');return;
 }
 const folder=join(dataDir,'migration-backups');await mkdir(folder,{recursive:true,mode:0o700});
 const path=join(folder,'before-community-publications-'+randomUUID()+'.sqlite');await backup(db,path);await chmod(path,0o600);
 const copy=new DatabaseSync(path,{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Publication backup integrity failed')}finally{copy.close()}
 const changed=ride=>`
  UPDATE community_ride_revisions SET revision=revision+1 WHERE ride_id ${ride};
  UPDATE community_publications SET status=CASE WHEN status='sending' OR (status='uncertain' AND post_id IS NULL) THEN status ELSE 'pending' END,attempts=CASE WHEN status='sending' THEN attempts ELSE 0 END,next_attempt=0,updated=unixepoch('now')*1000 WHERE ride_id ${ride};`;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`
   CREATE TABLE community_publications_schema(version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL,backup_path TEXT NOT NULL);
   CREATE TABLE community_publication_settings(platform TEXT PRIMARY KEY CHECK(platform IN ('telegram','vk')),enabled INTEGER NOT NULL DEFAULT 0,target TEXT NOT NULL DEFAULT '',public_url TEXT NOT NULL DEFAULT '',enabled_at INTEGER NOT NULL DEFAULT 0,paused_until INTEGER NOT NULL DEFAULT 0);
   INSERT INTO community_publication_settings(platform) VALUES('telegram'),('vk');
   CREATE TABLE community_ride_revisions(ride_id TEXT PRIMARY KEY,revision INTEGER NOT NULL DEFAULT 1);
   INSERT INTO community_ride_revisions(ride_id) SELECT id FROM rides;
   CREATE TABLE community_publications(id TEXT PRIMARY KEY,ride_id TEXT NOT NULL,platform TEXT NOT NULL REFERENCES community_publication_settings(platform),target TEXT NOT NULL,post_id TEXT,remote_url TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',published_revision INTEGER NOT NULL DEFAULT 0,payload_hash TEXT NOT NULL DEFAULT '',visibility TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL DEFAULT 0,create_started INTEGER,create_uncertain INTEGER NOT NULL DEFAULT 0,verified_at INTEGER,next_refresh INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '',lock_token TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(platform,target,ride_id));
   CREATE INDEX ix_community_due ON community_publications(platform,status,next_attempt,created);
   CREATE INDEX ix_community_ride ON community_publications(ride_id);
   CREATE INDEX ix_community_refresh ON community_publications(status,next_refresh);
   CREATE INDEX ix_community_rides_created ON rides(created,id);
   INSERT INTO background_state(name) VALUES('community_publications');
   CREATE TRIGGER community_new_ride AFTER INSERT ON rides BEGIN
    INSERT INTO community_ride_revisions(ride_id) VALUES(NEW.id);
    INSERT INTO community_publications(id,ride_id,platform,target,created,updated)
    SELECT lower(hex(randomblob(16))),NEW.id,s.platform,s.target,NEW.created,NEW.created FROM community_publication_settings s WHERE s.enabled=1 AND s.target<>'' AND NEW.created>=s.enabled_at;
   END;
   CREATE TRIGGER community_ride_changed AFTER UPDATE OF origin,destination,date,time,seats,price,car,cancelled,moderation_blocked,departure_at,departure_offset,driver_id ON rides
   WHEN NEW.origin IS NOT OLD.origin OR NEW.destination IS NOT OLD.destination OR NEW.date IS NOT OLD.date OR NEW.time IS NOT OLD.time OR NEW.seats IS NOT OLD.seats OR NEW.price IS NOT OLD.price OR NEW.car IS NOT OLD.car OR NEW.cancelled IS NOT OLD.cancelled OR NEW.moderation_blocked IS NOT OLD.moderation_blocked OR NEW.departure_at IS NOT OLD.departure_at OR NEW.departure_offset IS NOT OLD.departure_offset OR NEW.driver_id IS NOT OLD.driver_id
   BEGIN ${changed('=NEW.id')} END;
   CREATE TRIGGER community_ride_deleted AFTER DELETE ON rides BEGIN ${changed('=OLD.id')} END;
   CREATE TRIGGER community_booking_inserted AFTER INSERT ON requests WHEN NEW.status='accepted' BEGIN ${changed('=NEW.ride_id')} END;
   CREATE TRIGGER community_booking_changed AFTER UPDATE OF status,seats,ride_id ON requests
   WHEN (OLD.status='accepted' OR NEW.status='accepted') AND (NEW.status IS NOT OLD.status OR NEW.seats IS NOT OLD.seats OR NEW.ride_id IS NOT OLD.ride_id)
   BEGIN ${changed('IN (OLD.ride_id,NEW.ride_id)')} END;
   CREATE TRIGGER community_booking_deleted AFTER DELETE ON requests WHEN OLD.status='accepted' BEGIN ${changed('=OLD.ride_id')} END;
   CREATE TRIGGER community_driver_changed AFTER UPDATE OF name,blocked_at ON users WHEN NEW.name IS NOT OLD.name OR NEW.blocked_at IS NOT OLD.blocked_at
   BEGIN ${changed('IN (SELECT id FROM rides WHERE driver_id=NEW.id)')} END;
   CREATE TRIGGER community_account_erased AFTER INSERT ON account_deletions BEGIN ${changed('IN (SELECT id FROM rides WHERE driver_id=NEW.user_id)')} END;
  `);
  db.prepare('INSERT INTO community_publications_schema VALUES(1,?,?)').run(Date.now(),path);db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error}
}

// Separate additive migration: older Telegram workers continue to use schema v1.
export async function migrateVkPublicationPreferences(db,dataDir){
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='vk_ride_publication_preferences'").get())return;
 const folder=join(dataDir,'migration-backups');await mkdir(folder,{recursive:true,mode:0o700});
 const path=join(folder,'before-vk-publication-preferences-'+randomUUID()+'.sqlite');await backup(db,path);await chmod(path,0o600);
 const copy=new DatabaseSync(path,{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('VK preference backup integrity failed')}finally{copy.close()}
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE vk_ride_publication_preferences(ride_id TEXT PRIMARY KEY,allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),revision INTEGER NOT NULL DEFAULT 1);
  UPDATE community_publications SET status='pending',next_attempt=0 WHERE platform='vk' AND post_id IS NOT NULL AND status<>'sending';`);
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error}
}
