import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
const token='synthetic-max-bonus';const app=await isolatedServer({MAX_BOT_TOKEN:token,BONUS_PHONE_HMAC_KEY:'synthetic-secret-'.repeat(4)});
let db;
try{
 async function request(path,data,session){const r=await fetch(app.base+path,{method:data?'POST':'GET',headers:{...(data?{'content-type':'application/json'}:{}),...(session?{authorization:'Bearer '+session}:{})},body:data?JSON.stringify(data):undefined});return {status:r.status,data:await r.json()}}
 const user=(await request('/api/register',{username:'bonus_http',password:'synthetic-password'})).data;
 assert(user.token);const access=user.token;
 assert.equal((await request('/api/bonus')).status,401);
 const initial=(await request('/api/bonus',null,access)).data;assert.equal(initial.campaign.active,false);assert.equal(initial.geo.consent,null);
 assert.equal((await request('/api/admin/bonus',null,access)).status,403);
 assert.equal((await request('/api/bonus/location',{consent:true,latitude:56.85225,longitude:53.19862,accuracy:25},access)).data.city,'Ижевск');
 assert.equal((await request('/api/bonus/location',{consent:true,latitude:NaN,longitude:53.2,accuracy:25},access)).status,400);
 assert.equal((await request('/api/bonus/location',{consent:false},access)).status,200);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 db.prepare("INSERT INTO mini_accounts VALUES('max','556677',?)").run(user.user.id);
 const phone='79990000001',authDate=String(Math.floor(Date.now()/1000)),hash=createHmac('sha256',token).update('authDate='+authDate+'\nphone='+phone+'\nuserId=556677').digest('hex');
 assert.equal((await request('/api/bonus/phone',{consent:true,phone:'+'+phone,authDate,hash},access)).status,200);
 assert.equal((await request('/api/bonus/phone',{consent:true,phone:'+'+phone,authDate,hash},access)).status,409);
 const dash=(await request('/api/bonus',null,access)).data;assert.equal(dash.verified,true);assert.equal(dash.geo.consent,false);assert.equal(dash.items.length,0);
 assert(!(JSON.stringify(dash).includes(phone)));
 const state=(await request('/api/state',null,access)).data;assert.equal(state.bonusCampaign.active,false);assert.equal(state.currentUserId,user.user.id);
 assert.equal(db.prepare('SELECT count(*) n FROM bonus_awards').get().n,0);
 console.log('BONUS_HTTP_OK: authenticated API, disabled by default, MAX proof, consent, no phone leakage, existing shared state');
}finally{db?.close();await app.stop()}
