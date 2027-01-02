import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
import {welcomeSecret} from '../server/max-welcome.mjs';
const token='synthetic-welcome-http',app=await isolatedServer({MAX_BOT_TOKEN:token});
let db;
try{
 const path=app.base+'/api/bots/webhook/max-welcome';
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 const counts=()=>['users','rides','mini_accounts','bonus_awards'].map(t=>db.prepare('SELECT count(*) n FROM '+t).get().n);
 const before=counts();
 const res=(headers,data)=>fetch(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data)});
 const e={update_type:'bot_started',timestamp:Date.now(),user:{user_id:99999999}};
 assert.equal((await res({},e)).status,403);
 assert.equal((await res({'x-max-bot-api-secret':'wrong'},e)).status,403);
 const r=await res({'x-max-bot-api-secret':welcomeSecret(token)},{update_type:'healthcheck',timestamp:Date.now()});
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,ignored:true});
 assert.deepEqual(counts(),before);assert.equal((await fetch(app.base+'/api/health')).status,200);
 console.log('PASS MAX welcome HTTP route, authenticated non-sending event, no user/trip changes');
}finally{db?.close();await app.stop()}
