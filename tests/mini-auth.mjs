import {DatabaseSync} from 'node:sqlite';
import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {createMiniAuth} from '../server/mini-auth.mjs';

const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,salt TEXT,hash TEXT,name TEXT,role TEXT,created INTEGER,blocked_at INTEGER);
CREATE TABLE bot_identities(platform,external_id,user_id,active);
CREATE TABLE privacy_consents(id,kind,policy,accepted,created);`);
const env={TELEGRAM_BOT_TOKEN:'test1',MAX_BOT_TOKEN:'test2'};
const get=(sql,...params)=>db.prepare(sql).get(...params);
const run=(sql,...params)=>db.prepare(sql).run(...params);
let n=0;
const clock=()=>1800000000000;
const enter=createMiniAuth({db,get,run,clock,env,fail:msg=>Error(msg),policy:()=>1,unavailable:()=>false,
 tx:fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result}catch(err){db.exec('ROLLBACK');throw err}},
 hash:async p=>p,byEmail:()=>null});
function launch(provider,id=1,age=0){
 const params=new URLSearchParams({auth_date:String(clock()/1000-age),query_id:String(++n),user:JSON.stringify({id,first_name:'Иван'})});
 const key=createHmac('sha256','WebAppData').update(provider==='max'?env.MAX_BOT_TOKEN:env.TELEGRAM_BOT_TOKEN).digest();
 params.set('hash',createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
 return {provider,initData:params.toString(),action:'check'};
}
for(const provider of ['telegram','max']){
 const data=launch(provider);
 assert.equal(await enter(data),null);
 await assert.rejects(enter({...data,action:'create'}));
 const user=await enter({...data,action:'create',termsAccepted:true});
 assert.equal(user.name,'Иван');
 await assert.rejects(enter(data));
 assert.equal((await enter(launch(provider))).id,user.id);
 await assert.rejects(enter(launch(provider,1,310)));
 await assert.rejects(enter({...data,initData:launch(provider).initData+'&hash=x'}));
 await assert.rejects(enter({...data,initData:launch(provider).initData.replace('Иван','test')+'&x=1'}));
 run('UPDATE users SET blocked_at=1 WHERE id=?',user.id);
 await assert.rejects(enter(launch(provider)));
}
assert.equal(get('SELECT COUNT(*) AS n FROM users').n,2);
run("INSERT INTO users(id,username,hash,role) VALUES('u','driver','password','user')");
for(const provider of ['telegram','max']){
 const data={...launch(provider,2),action:'link',login:'driver'};
 await assert.rejects(enter({...data,password:'bad'}));
 assert.equal((await enter({...data,password:'password'})).id,'u');
 assert.equal((await enter(launch(provider,2))).id,'u');
}
console.log('MINI_AUTH_OK');
