import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {retryVkKeyboardDialogs} from '../deploy/repair-vk-messaging.mjs';

const db=new DatabaseSync(':memory:'),now=1000000000;
try{
 db.exec("CREATE TABLE bot_identities(id TEXT PRIMARY KEY,platform TEXT,active INTEGER);CREATE TABLE bot_outbox(id INTEGER PRIMARY KEY,identity_id TEXT,kind TEXT,status TEXT,last_error TEXT,created INTEGER,attempts INTEGER,next_attempt INTEGER);INSERT INTO bot_identities VALUES('vk','vk',1),('telegram','telegram',1),('inactive','vk',0)");
 const add=db.prepare('INSERT INTO bot_outbox VALUES(?,?,?,?,?,?,3,0)');
 add.run(1,'vk','dialog','failed','api_912',now);
 add.run(2,'vk','dialog','sent','',now);
 add.run(3,'telegram','dialog','failed','api_912',now);
 add.run(4,'vk','broadcast','failed','api_912',now);
 add.run(5,'inactive','dialog','failed','api_912',now);
 add.run(6,'vk','dialog','uncertain','api_912',now);
 add.run(7,'vk','dialog','failed','api_100',now);
 add.run(8,'vk','dialog','failed','api_912',now-86400001);
 assert.deepEqual(retryVkKeyboardDialogs(db,{now}),[1]);
 assert.deepEqual({...db.prepare('SELECT status,attempts,next_attempt FROM bot_outbox WHERE id=1').get()},{status:'retry',attempts:0,next_attempt:now});
 assert.deepEqual(retryVkKeyboardDialogs(db,{now}),[],'repair preserves IDs and does not enqueue duplicates');
 for(const [id,status] of [[2,'sent'],[3,'failed'],[4,'failed'],[5,'failed'],[6,'uncertain'],[7,'failed'],[8,'failed']])assert.equal(db.prepare('SELECT status FROM bot_outbox WHERE id=?').get(id).status,status);
 console.log('PASS: VK repair retries only recent active dialog replies explicitly rejected with API 912; delivered, ambiguous, inactive, old, broadcast and Telegram messages are preserved');
}finally{db.close()}
