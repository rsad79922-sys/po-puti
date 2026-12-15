import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {vkOAuthFixture} from './helpers/vk-oauth-fixture.mjs';
const app=await vkOAuthFixture();
try{
 const driver=await app.api('/register',null,{username:'oauth_driver',password:'oauth_fixture_password'}),passenger=await app.api('/register',null,{username:'oauth_passenger',password:'oauth_fixture_password'});
 const ride=await app.createRide(driver),usersBefore=app.db.prepare('SELECT count(*) n FROM users').get().n;
 assert.equal(app.posts.size,0);await app.restart(ride.id);
 const page=await fetch(app.base+'/vk-connect');assert.equal(page.status,200);const html=await page.text(),script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];assert(script);new Script(script);
 const forbidden=await fetch(app.base+'/api/bots/vk/oauth/start',{method:'POST',headers:{origin:'https://evil.test','content-type':'application/json'},body:'{}'});assert.equal(forbidden.status,403);
 const begun=await fetch(app.base+'/api/bots/vk/oauth/start',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),cookie=begun.headers.get('set-cookie').split(';')[0],url=new URL((await begun.json()).authorizationUrl);app.setChallenge(url.searchParams.get('code_challenge'));
 const callback=new URL(app.base+'/api/bots/vk/oauth/callback');callback.searchParams.set('state',url.searchParams.get('state'));callback.searchParams.set('code',app.code);callback.searchParams.set('device_id','browser-device');
 const done=await fetch(callback,{headers:{cookie},redirect:'manual'});assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/vk-connected');
 const job=()=>app.db.prepare("SELECT * FROM community_publications WHERE ride_id=? AND platform='vk'").get(ride.id);
 await app.wait(()=>job()?.status==='published'&&job()?.verified_at);assert.equal(app.posts.size,1);const first=job(),id=first.post_id;assert(app.posts.get(id).text.includes('#/ride/'+ride.id));assert(app.posts.get(id).text.includes('Забронировать место'));
 assert.equal(app.db.prepare('SELECT count(*) n FROM users').get().n,usersBefore,'VK admin authorization creates no second app account');assert.equal(app.db.prepare("SELECT count(*) n FROM community_publications WHERE platform='telegram'").get().n,0);
 const request=await app.api('/requests',passenger,{rideId:ride.id,seats:2});await app.api('/requests/'+request.id+'/accept',driver,{});await app.wait(()=>app.posts.get(id).text.includes('Свободных мест: 1'));
 await app.api('/rides/'+ride.id+'/cancel',driver,{});await app.wait(()=>app.posts.get(id).text.includes('Поездка отменена'));assert.equal(app.posts.size,1);assert.equal(job().post_id,id);
 await app.restart(ride.id);await app.wait(()=>job().status==='published');assert.equal(app.posts.size,1);assert.equal(job().post_id,id);
 const next=await app.createRide(driver);await app.wait(()=>app.db.prepare("SELECT status FROM community_publications WHERE ride_id=? AND platform='vk'").get(next.id)?.status==='published');assert.equal(app.posts.size,2,'a real app API creation publishes after server OAuth');
 console.log('PASS: real HTTP PKCE callback activates existing ride, no account duplication, same-post seat/cancel edits, persisted credentials and automatic publication after restart (isolated providers/DB)');
}finally{await app.stop()}
