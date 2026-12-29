import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createVkMembership,migrateVkMembership,VK_MEMBERSHIP_RETENTION_DAYS} from '../server/vk-membership.mjs';

const db=new DatabaseSync(':memory:');
const DAY=86400000,initial=Date.UTC(2026,0,1);let time=initial;
const life={clock:()=>time,get:(sql,...p)=>db.prepare(sql).get(...p),run:(sql,...p)=>db.prepare(sql).run(...p),tx:fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}};
const env={VK_GROUP_ID:'123456',VK_MEMBERSHIP_ENABLED:'1',VK_MEMBERSHIP_HMAC_KEY:'synthetic-membership-key-'.repeat(3)};
const e=(key,externalId,membership)=>({key,externalId,membership});
migrateVkMembership(db);assert.equal(VK_MEMBERSHIP_RETENTION_DAYS,90);
const ledger=createVkMembership(life,env);
try{
 ledger.record(e('ev-a','10001','join'));
 ledger.record(e('ev-b','10002','join'));
 time+=89*DAY;
 ledger.record(e('ev-a','10001','join')); // replay cannot renew the member or event
 ledger.record(e('ev-c','10002','leave')); // distinct event renews second member
 assert.deepEqual(ledger.cleanup(),{events:0,members:0});
 assert.equal(ledger.summary().observed,2);
 assert.equal(ledger.summary().joinEvents,2);
 time=initial+90*DAY;
 const window=ledger.summary(); // counters exclude expired records immediately
 assert.equal(window.observed,1);assert.equal(window.joinEvents,0);assert.equal(window.leaveEvents,1);
 assert.equal(life.get('SELECT count(*) n FROM vk_membership_events').n,3);
 // Cleanup is run on startup even when intake is explicitly disabled.
 const disabled=createVkMembership(life,{...env,VK_MEMBERSHIP_ENABLED:'0'});
 disabled.start();disabled.stop();
 assert.equal(life.get('SELECT count(*) n FROM vk_membership_events').n,1);
 assert.equal(life.get('SELECT count(*) n FROM vk_membership_members').n,1);
 assert.equal(disabled.summary().enabled,false);
 ledger.record(e('ev-c','10002','leave')); // dedup survives cleanup/restart inside window
 assert.equal(life.get('SELECT count(*) n FROM vk_membership_events').n,1);
 assert.equal(life.get('SELECT received_at FROM vk_membership_members').received_at,initial+89*DAY);
 time=initial+179*DAY;
 assert.deepEqual(ledger.cleanup(),{events:1,members:1});
 assert.equal(ledger.summary().observed,0);assert.equal(ledger.summary().lastReceivedAt,null);
 assert.equal(life.get('SELECT count(*) n FROM vk_membership_key_guard').n,1);
 console.log('PASS: VK membership 90-day expiration, startup cleanup while disabled, current-window replay dedup and rolling counters');
}finally{ledger.stop();db.close();}
