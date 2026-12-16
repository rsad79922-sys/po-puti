import assert from 'node:assert/strict';
import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {vkOAuthFixture} from './helpers/vk-oauth-fixture.mjs';
const app=await vkOAuthFixture('https://mini.example.test',{miniApp:true});
async function landing(){const r=await fetch(app.base+'/vk-miniapp/');assert.equal(r.status,200);assert.equal(r.headers.get('x-frame-options'),null);assert.match(r.headers.get('content-security-policy'),/frame-ancestors https:\/\/vk\.ru/);assert.equal(r.headers.get('cache-control'),'no-store');const html=await r.text();assert(!html.includes(app.token));return JSON.parse(html.match(/<script type="application\/json" id="miniapp-config" nonce="[^"]+">([^<]+)<\/script>/)[1]);}
async function connect(config,extra={},origin=app.origin){const r=await fetch(app.base+config.connect,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({nonce:config.nonce,accessToken:app.token,expires:Math.floor(Date.now()/1000)+3600,...extra})});const body=await r.json();assert(!JSON.stringify(body).includes(app.token));return {status:r.status,body};}
try{
 const driver=await app.api('/register',null,{username:'mini_driver',password:'isolated_fixture_password'}),passenger=await app.api('/register',null,{username:'mini_passenger',password:'isolated_fixture_password'});
 const ride=await app.createRide(driver),usersBefore=app.db.prepare('SELECT count(*) n FROM users').get().n;await app.restart(ride.id);
 const old=await fetch(app.base+'/vk-connect',{redirect:'manual'});assert.equal(old.status,303);assert.equal(old.headers.get('location'),'https://vk.ru/app54885524');
 const bridge=await fetch(app.base+'/vk-miniapp/bridge.js');assert.equal(bridge.status,200);assert.match(bridge.headers.get('content-type'),/javascript/);assert((await bridge.text()).length>1000);
 const first=await landing();assert.equal((await connect(first,{},'https://evil.test')).status,403);
 assert.equal((await connect({...first,nonce:'x'.repeat(43)})).status,409);
 app.setAdmin(false);const noAdmin=await connect(first);assert.equal(noAdmin.status,403);assert.match(noAdmin.body.error,/не является администратором/);assert.equal(app.posts.size,0);app.setAdmin(true);
 app.setAuthFailure(true);const rejected=await connect(await landing());assert.equal(rejected.status,403);assert.match(rejected.body.error,/ограничил действие/);assert.doesNotMatch(rejected.body.error,/администратор|192\.0\.2\.41/);assert.equal((await(await fetch(app.base+'/vk-miniapp/status')).json()).lastError,'vk_api_5_ip_restricted');assert.equal(app.posts.size,0);app.setAuthFailure(false);
 app.setApplicationId(999);assert.equal((await connect(await landing())).status,403);app.setApplicationId(54885524);
 const granted=await landing(),result=await connect(granted);assert.equal(result.status,200);assert.equal(result.body.authorizationSource,'miniapp');
 assert.equal((await connect(granted)).status,409,'one browser authorization cannot be submitted twice');
 const job=()=>app.db.prepare("SELECT * FROM community_publications WHERE platform='vk' AND ride_id=?").get(ride.id);
 await app.wait(()=>job()?.status==='published'&&job()?.verified_at);assert.equal(app.posts.size,1);const id=job().post_id;assert(app.posts.get(id).text.includes('#/ride/'+ride.id));assert(app.posts.get(id).text.includes('Забронировать место'));
 assert.equal(app.db.prepare('SELECT count(*) n FROM users').get().n,usersBefore,'admin grant creates no duplicate application account');
 const credential=join(app.dir,'vk-publication-oauth','credentials.env');assert.equal((await lstat(credential)).mode&0o077,0);assert(!(await readFile(credential,'utf8')).includes(app.token));
 const status=await(await fetch(app.base+'/vk-miniapp/status')).json();assert.equal(status.connected,true);assert.equal(status.authorizationSource,'miniapp');assert(status.expiresAt>Date.now());assert(!JSON.stringify(status).includes(app.token));
 const stale=await connect(await landing(),{expires:1});assert.equal(stale.status,403);assert.equal((await(await fetch(app.base+'/vk-miniapp/status')).json()).connected,true,'rejected grant does not poison an existing valid connection');
 const request=await app.api('/requests',passenger,{rideId:ride.id,seats:2});await app.api('/requests/'+request.id+'/accept',driver,{});await app.wait(()=>app.posts.get(id).text.includes('Свободных мест: 1'));
 await app.restart(ride.id);await app.wait(()=>job()?.status==='published');assert.equal(job().post_id,id);assert.equal(app.posts.size,1);
 await app.api('/rides/'+ride.id+'/cancel',driver,{});await app.wait(()=>app.posts.get(id).text.includes('Поездка отменена'));assert.equal(app.posts.size,1);
 assert(!app.calls.some(c=>c.method==='token'),'Mini App tokens are not falsely refreshed through an incompatible VK ID flow');
 console.log('PASS: existing Mini App HTTP bridge grant, app/admin permission checks, origin and replay protection, private credentials, no account/post duplication, persisted grant and real shared booking/cancel updates (isolated DB/provider)');
}finally{await app.stop()}
