import {backup, DatabaseSync} from 'node:sqlite';
import {mkdir, chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {migrateVkMembership} from './vk-membership.mjs';
import {migrateVkRouteFilters} from './vk-route-filters.mjs';

// Metadata lives alongside the application's users/rides/requests. No second user database.
export async function migrateBots(db, dir) {
 if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='bots_schema'").get()) {
  if (db.prepare('SELECT max(version) v FROM bots_schema').get().v !== 1) throw Error('Unsupported bots schema');
  migrateVkMembership(db);
  migrateVkRouteFilters(db);
  return;
 }
 const folder=join(dir,'migration-backups'); await mkdir(folder,{recursive:true,mode:0o700});
 const path=join(folder,'before-bots-v1-'+randomUUID()+'.sqlite'); await backup(db,path); await chmod(path,0o600);
 const copy=new DatabaseSync(path,{readOnly:true});
 try {if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Bots backup integrity failed');} finally {copy.close();}
 db.exec('BEGIN IMMEDIATE');
 try {
  db.exec(`
   ALTER TABLE requests ADD COLUMN seats INTEGER NOT NULL DEFAULT 1 CHECK(seats BETWEEN 1 AND 7);
   CREATE TABLE bot_operations(kind TEXT NOT NULL,entity_id TEXT NOT NULL,platform TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(kind,entity_id));
   CREATE TABLE bot_settings(platform TEXT PRIMARY KEY CHECK(platform IN ('telegram','vk')),enabled INTEGER NOT NULL DEFAULT 0,paused_until INTEGER NOT NULL DEFAULT 0);
   INSERT INTO bot_settings(platform) VALUES('telegram'),('vk');
   CREATE TABLE bot_identities(id TEXT PRIMARY KEY,platform TEXT NOT NULL REFERENCES bot_settings(platform),external_id TEXT NOT NULL,user_id TEXT REFERENCES users(id),active INTEGER NOT NULL DEFAULT 1,marketing INTEGER NOT NULL DEFAULT 0,state_json TEXT NOT NULL DEFAULT '{}',state_at INTEGER NOT NULL,created INTEGER NOT NULL,last_sent INTEGER NOT NULL DEFAULT 0,UNIQUE(platform,external_id));
   CREATE UNIQUE INDEX ix_bot_user_platform ON bot_identities(user_id,platform) WHERE user_id IS NOT NULL;
   CREATE TABLE bot_links(token_hash TEXT PRIMARY KEY,identity_id TEXT NOT NULL REFERENCES bot_identities(id),expires INTEGER NOT NULL,pending_user_id TEXT REFERENCES users(id),code_hash TEXT,attempts INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE bot_route_subscriptions(id TEXT PRIMARY KEY,identity_id TEXT NOT NULL REFERENCES bot_identities(id),origin TEXT NOT NULL,destination TEXT NOT NULL,reverse INTEGER NOT NULL DEFAULT 0,date_from TEXT NOT NULL,date_to TEXT NOT NULL,expires INTEGER NOT NULL,active INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL);
   CREATE INDEX ix_bot_route ON bot_route_subscriptions(origin,destination,active,expires);
   CREATE INDEX ix_bot_subscription_owner ON bot_route_subscriptions(identity_id,created);
   CREATE TABLE bot_inbox(id INTEGER PRIMARY KEY AUTOINCREMENT,platform TEXT NOT NULL,event_key TEXT NOT NULL,identity_id TEXT NOT NULL REFERENCES bot_identities(id),payload TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL,last_error TEXT NOT NULL DEFAULT '',UNIQUE(platform,event_key));
   CREATE INDEX ix_bot_inbox_due ON bot_inbox(status,id);
   CREATE TABLE bot_ride_events(id INTEGER PRIMARY KEY AUTOINCREMENT,ride_id TEXT NOT NULL REFERENCES rides(id),created INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,done INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX ix_bot_ride_events_due ON bot_ride_events(done,id);
   CREATE TABLE bot_campaigns(code TEXT PRIMARY KEY,source TEXT NOT NULL,referrer_id TEXT REFERENCES users(id),ride_id TEXT REFERENCES rides(id),active INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL);
   CREATE UNIQUE INDEX ix_bot_personal_link ON bot_campaigns(referrer_id) WHERE ride_id IS NULL AND referrer_id IS NOT NULL;
   CREATE TABLE bot_visits(id TEXT PRIMARY KEY,code TEXT NOT NULL REFERENCES bot_campaigns(code),channel TEXT NOT NULL,created INTEGER NOT NULL);
   CREATE INDEX ix_bot_visit_campaign ON bot_visits(code,created);
   CREATE TABLE bot_attributions(user_id TEXT PRIMARY KEY REFERENCES users(id),code TEXT NOT NULL REFERENCES bot_campaigns(code),created INTEGER NOT NULL,is_new INTEGER NOT NULL);
   CREATE TABLE bot_identity_sources(identity_id TEXT PRIMARY KEY REFERENCES bot_identities(id),code TEXT NOT NULL REFERENCES bot_campaigns(code),created INTEGER NOT NULL);
   CREATE TABLE bot_broadcasts(id TEXT PRIMARY KEY,text TEXT NOT NULL,platform TEXT NOT NULL,created INTEGER NOT NULL,cursor INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'draft');
   CREATE TABLE bot_templates(kind TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE bot_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,identity_id TEXT NOT NULL REFERENCES bot_identities(id),event_key TEXT NOT NULL,kind TEXT NOT NULL,ref_id TEXT,payload TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_attempt INTEGER NOT NULL,created INTEGER NOT NULL,delivered_at INTEGER,last_error TEXT NOT NULL DEFAULT '',UNIQUE(identity_id,event_key));
   CREATE INDEX ix_bot_outbox_due ON bot_outbox(status,next_attempt,id);
   CREATE INDEX ix_bot_outbox_identity ON bot_outbox(identity_id,status);
   CREATE TABLE bots_schema(version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL,backup_path TEXT NOT NULL);
   INSERT INTO background_state(name) VALUES('bots');
   CREATE TRIGGER bots_new_ride AFTER INSERT ON rides BEGIN
    INSERT INTO bot_ride_events(ride_id,created) VALUES(NEW.id,NEW.created);
   END;
   CREATE TRIGGER bots_notification AFTER INSERT ON notifications BEGIN
    INSERT OR IGNORE INTO bot_outbox(identity_id,event_key,kind,ref_id,next_attempt,created)
    SELECT id,'notification:'||NEW.id,'notification',NEW.id,NEW.created,NEW.created FROM bot_identities WHERE user_id=NEW.recipient_id AND active=1;
   END;
   CREATE TRIGGER bots_user_blocked AFTER UPDATE OF blocked_at ON users WHEN NEW.blocked_at IS NOT NULL BEGIN
    UPDATE bot_outbox SET status='cancelled',payload='{}',last_error='' WHERE identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.id) AND status IN ('pending','retry','sending');
    UPDATE bot_identities SET active=0,marketing=0,state_json='{}' WHERE user_id=NEW.id;
    DELETE FROM bot_links WHERE pending_user_id=NEW.id OR identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.id);
   END;
   CREATE TRIGGER bots_account_erased AFTER INSERT ON account_deletions BEGIN
    DELETE FROM bot_route_subscriptions WHERE identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.user_id);
    UPDATE bot_inbox SET payload='{}' WHERE identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.user_id);
    UPDATE bot_outbox SET payload='{}',last_error='' WHERE identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.user_id);
    DELETE FROM bot_identity_sources WHERE identity_id IN (SELECT id FROM bot_identities WHERE user_id=NEW.user_id);
    UPDATE bot_identities SET external_id='erased:'||id,user_id=NULL,active=0,marketing=0,state_json='{}' WHERE user_id=NEW.user_id;
    UPDATE bot_campaigns SET active=0 WHERE referrer_id=NEW.user_id;
    DELETE FROM bot_attributions WHERE user_id=NEW.user_id;
   END;
   CREATE TRIGGER booking_capacity_insert BEFORE INSERT ON requests WHEN NEW.status='accepted' BEGIN
    SELECT CASE WHEN NEW.seats+COALESCE((SELECT sum(seats) FROM requests WHERE ride_id=NEW.ride_id AND status='accepted'),0)>(SELECT seats FROM rides WHERE id=NEW.ride_id) THEN RAISE(ABORT,'Booking capacity exceeded') END;
   END;
   CREATE TRIGGER booking_capacity_update BEFORE UPDATE OF status,seats,ride_id ON requests WHEN NEW.status='accepted' BEGIN
    SELECT CASE WHEN NEW.seats+COALESCE((SELECT sum(seats) FROM requests WHERE ride_id=NEW.ride_id AND status='accepted' AND id<>OLD.id),0)>(SELECT seats FROM rides WHERE id=NEW.ride_id) THEN RAISE(ABORT,'Booking capacity exceeded') END;
   END;
  `);
  db.prepare('INSERT INTO bots_schema VALUES(1,?,?)').run(Date.now(),path);
  db.exec('COMMIT');
 } catch(error) {db.exec('ROLLBACK');throw error;}
 migrateVkMembership(db);
  migrateVkRouteFilters(db);
}
