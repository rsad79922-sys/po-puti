import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {isolatedServer} from './helpers/server.mjs';
import {createBots} from '../server/bots.mjs';
import {lifecycle} from '../server/lifecycle.mjs';

const app=await isolatedServer(),db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));
let worker;
try{
 const env={PUBLIC_ORIGIN:'https://app.example.test',TELEGRAM_BOT_TOKEN:'12345:'+'x'.repeat(35),TELEGRAM_BOT_USERNAME:'poputi_fixture_bot',TELEGRAM_WEBHOOK_SECRET:'s'.repeat(40),VK_BOT_TOKEN:'vk-fixture-token',VK_GROUP_ID:'123',VK_CONFIRMATION_CODE:'code',VK_CALLBACK_SECRET:'v'.repeat(40)};
 let time=Date.now(),answer={ok:true};const sent=[];
 const l=lifecycle(db,{clock:()=>time}),{get,run}=l;
 const i=randomUUID();run('INSERT INTO bot_identities(id,platform,external_id,state_at,created) VALUES(?,?,?,?,?)',i,'telegram','123',time,time);
 run("UPDATE bot_settings SET enabled=1 WHERE platform='telegram'");
 const make=()=>createBots(l,{env,privacy:{isUnavailable:()=>false},transport:{send:async(identity,message,id)=>{sent.push({id,message});return answer;}}});
 worker=make();
 function enqueue(key){return Number(run("INSERT INTO bot_outbox(identity_id,event_key,kind,payload,next_attempt,created) VALUES(?,?,'dialog',?,?,?)",i,key,JSON.stringify({text:key,buttons:[]}),time,time).lastInsertRowid);}
 const first=enqueue('once');await worker.kick();assert.equal(get('SELECT status FROM bot_outbox WHERE id=?',first).status,'sent');await worker.kick();assert.equal(sent.length,1);
 time+=2000;const retry=enqueue('retry');answer={ok:false,retry:true,throttle:true,retryAfter:30,code:'api_429'};await worker.kick();
 let row=get('SELECT * FROM bot_outbox WHERE id=?',retry);assert.equal(row.status,'retry');assert(row.next_attempt>=time+30000);
 assert.equal(get("SELECT paused_until FROM bot_settings WHERE platform='telegram'").paused_until,row.next_attempt);
 await worker.kick();assert.equal(sent.length,2,'respect flood wait');time=row.next_attempt+1;answer={ok:true};await worker.kick();assert.equal(sent.at(-1).id,retry);assert.equal(get('SELECT attempts FROM bot_outbox WHERE id=?',retry).attempts,2);
 time+=2000;const uncertain=enqueue('unknown');answer={ok:false,ambiguous:true,code:'network'};await worker.kick();assert.equal(get('SELECT status FROM bot_outbox WHERE id=?',uncertain).status,'uncertain');const count=sent.length;time+=86400000;await worker.kick();assert.equal(sent.length,count,'Telegram ambiguous sends must not be blindly repeated');
 time+=2000;const blocked=enqueue('blocked');enqueue('pending-after-block');answer={ok:false,blocked:true,code:'recipient_unavailable'};await worker.kick();assert.equal(get('SELECT active FROM bot_identities WHERE id=?',i).active,0);assert.equal(get('SELECT status FROM bot_outbox WHERE event_key=?','pending-after-block').status,'cancelled');
 // Crash recovery: do not replay uncertain Telegram sends or repeat partially processed commands.
 run('UPDATE bot_identities SET active=1 WHERE id=?',i);const crash=enqueue('crash');run("UPDATE bot_outbox SET status='sending' WHERE id=?",crash);
 const v=randomUUID();run('INSERT INTO bot_identities(id,platform,external_id,state_at,created) VALUES(?,?,?,?,?)',v,'vk','456',time,time);
 const vk=Number(run("INSERT INTO bot_outbox(identity_id,event_key,kind,next_attempt,created,status) VALUES(?,'crash','dialog',?,?,'sending')",v,time,time).lastInsertRowid);
 run("INSERT INTO bot_inbox(platform,event_key,identity_id,payload,status,created) VALUES('telegram','partial',?,'{}','processing',?)",i,time);
 await worker.stop();
 run('INSERT INTO vk_membership_events VALUES(?,?,?,?)','123','f'.repeat(64),'join',time-90*86400000);
 run('INSERT INTO vk_membership_members VALUES(?,?,?,?)','123','a'.repeat(64),1,time-90*86400000);
 worker=make();worker.start();
 assert.equal(get('SELECT count(*) n FROM vk_membership_events').n,0,'startup retention runs while membership intake is disabled');
 assert.equal(get('SELECT count(*) n FROM vk_membership_members').n,0);
 assert.equal(get('SELECT status FROM bot_outbox WHERE id=?',crash).status,'uncertain');assert.equal(get('SELECT status FROM bot_outbox WHERE id=?',vk).status,'retry');
 assert.equal(get("SELECT status FROM bot_inbox WHERE event_key='partial'").status,'failed');
 assert(get("SELECT 1 FROM bot_outbox WHERE event_key LIKE 'recovery:%'"));
 console.log('PASS: persisted queue, deduplication, exponential retry/flood wait, ambiguous Telegram delivery, blocked recipients and restart recovery');
}finally{if(worker)await worker.stop();db.close();await app.stop();}
