import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
const app=await isolatedServer();let db;
try{
 async function request(path,data,session){const r=await fetch(app.base+path,{method:data?'POST':'GET',headers:{...(data?{'content-type':'application/json'}:{}),...(session?{authorization:'Bearer '+session}:{})},body:data?JSON.stringify(data):undefined});return {status:r.status,data:await r.json()}}
 const user=(await request('/api/register',{username:'vk_draft_admin',password:'synthetic-passphrase'})).data;
 assert(user.token);const access=user.token,path='/api/admin/vk-bonus-draft';
 assert.equal((await request(path)).status,401);assert.equal((await request(path,null,access)).status,403);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.user.id);
 const maxBefore=db.prepare('SELECT * FROM bonus_campaign WHERE id=1').get();
 assert.equal((await request(path,null,access)).data.draft.active,false);
 const d={driver:100,passenger:100,budget:1000,userCap:200,driverCap:100,startDate:'2026-12-29',endDate:'2027-01-10',routes:[['Уфа','Нефтекамск']],reason:'Тест проекта'};
 assert.equal((await request(path,{...d,active:true},access)).status,400);
 const saved=await request(path,d,access);assert.equal(saved.status,200);assert.equal(saved.data.draft.active,false);assert.equal(saved.data.draft.driver,100);assert.equal(saved.data.preview.actualAwardedRubles,0);
 assert.equal((await request(path,null,access)).data.draft.budget,1000);
 assert.notEqual((await request(path+'/enable',{},access)).status,200);
 assert.equal(db.prepare('SELECT count(*) n FROM bonus_awards').get().n,0);
 assert.deepEqual(db.prepare('SELECT * FROM bonus_campaign WHERE id=1').get(),maxBefore);
 assert.equal(db.prepare("SELECT count(*) n FROM admin_audit_log WHERE entity_type='vk_bonus_draft'").get().n,1);
 console.log('VK_BONUS_DRAFT_HTTP_OK: authenticated admin-only API, saved draft, impossible activation and unchanged MAX');
}finally{db?.close();await app.stop()}
