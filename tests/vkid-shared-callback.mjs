import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVkIdWeb} from '../server/vkid-web.mjs';
import {createVkPublicationOAuth,VK_OAUTH_CALLBACK} from '../server/vk-publication-oauth.mjs';
const origin='https://shared-vkid.example.test',callback=origin+VK_OAUTH_CALLBACK;
const env={PUBLIC_ORIGIN:origin,VK_OAUTH_CLIENT_ID:'54973446',VK_GROUP_ID:'244253179',VKID_WEB_CLIENT_ID:'54973446',VKID_WEB_AUTH_ENABLED:'true',VKID_WEB_AUTH_VISIBLE:'true',VKID_WEB_ALLOW_SHARED_CLIENT:'true',VKID_WEB_USE_REGISTERED_CALLBACK:'true',VKID_WEB_REDIRECT_URI:callback};
const root=await mkdtemp(join(tmpdir(),'poputi-shared-vkid-'));
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,salt TEXT,hash TEXT,name TEXT,role TEXT,created INTEGER,blocked_at INTEGER);
 CREATE TABLE mini_accounts(provider TEXT,external TEXT,user_id TEXT,PRIMARY KEY(provider,external),UNIQUE(provider,user_id));
 CREATE TABLE privacy_consents(user_id TEXT,category TEXT,version TEXT,granted INTEGER,updated_at INTEGER,PRIMARY KEY(user_id,category));`);
const get=(sql,...args)=>db.prepare(sql).get(...args),run=(sql,...args)=>db.prepare(sql).run(...args);
const tx=fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
run("INSERT INTO users VALUES('owner','owner','salt','password','Owner','admin',0,NULL)");
run("INSERT INTO users VALUES('differentAdmin','different_admin','salt','password','Different admin','admin',0,NULL)");
run("INSERT INTO users VALUES('ordinary','ordinary','salt','password','Ordinary','user',0,NULL)");
let wallCalls=0,userCalls=0,wallActivated=0,issuedSessions=0,wallChallenge='',userChallenge='',userState='';
const wallAccess='vk2.a.'+'A'.repeat(64),wallRefresh='vk2.a.'+'R'.repeat(64),wallCode='vk2.code.'+'W'.repeat(64),userCode='synthetic-code-user-only';
const fakeWall=async(url,options)=>{
 const u=new URL(url),p=Object.fromEntries(options.body);
 if(u.hostname==='id.vk.com'){
  wallCalls++;assert.equal(u.pathname,'/oauth2/auth');assert.equal(p.grant_type,'authorization_code');assert.equal(p.client_id,env.VK_OAUTH_CLIENT_ID);assert.equal(p.code,wallCode);assert.equal(p.redirect_uri,callback);
  assert.equal(createHash('sha256').update(p.code_verifier).digest('base64url'),wallChallenge);
  return new Response(JSON.stringify({access_token:wallAccess,refresh_token:wallRefresh,expires_in:3600,scope:'wall'}));
 }
 assert.equal(u.hostname,'api.vk.com');assert.equal(p.access_token,wallAccess);
 const response={'users.get':[{id:123}],'account.getAppPermissions':8192,'groups.getById':{groups:[{id:244253179,is_admin:1}]},'wall.get':{items:[]}}[u.pathname.split('/').at(-1)];
 assert.notEqual(response,undefined);return new Response(JSON.stringify({response}));
};
const fakeUser=async(url,options)=>{
 userCalls++;const u=new URL(url),q=u.searchParams,body=options.body;assert.equal(u.origin,'https://id.vk.com');assert.equal(q.get('client_id'),'54973446');
 assert(!q.has('client_secret')&&!q.has('service_token')&&!body.has('client_secret')&&!body.has('service_token'));
 if(u.pathname==='/oauth2/auth'){
  assert.equal(q.get('redirect_uri'),callback);assert.equal(q.get('state'),userState);assert.equal(body.get('code'),userCode);
  assert.equal(createHash('sha256').update(q.get('code_verifier')).digest('base64url'),userChallenge);
  return new Response(JSON.stringify({access_token:'synthetic-user-access',token_type:'Bearer',expires_in:3600,state:userState,user_id:987654,scope:'vkid.personal_info'}));
 }
 assert.equal(u.pathname,'/oauth2/user_info');assert.equal(body.get('access_token'),'synthetic-user-access');
 return new Response(JSON.stringify({user:{user_id:'987654',first_name:'not stored',email:'not-stored@example.test'}}));
};
const wall=await createVkPublicationOAuth({clock:Date.now,run:()=>({changes:1}),get:()=>null},{env,dataDir:root,fetcher:fakeWall,onConnected:async()=>{wallActivated++;}});
const options={env,get,run,tx,fail:(message,status)=>Object.assign(Error(message),{status}),unavailable:()=>false,byEmail:()=>null,hash:async p=>p,policy:()=>'terms-v8',
 actorOf:req=>{const x=String(req.headers.cookie||'').match(/(?:^|; )session=(owner|differentAdmin|ordinary)/)?.[1];return x?get('SELECT * FROM users WHERE id=?',x):null;},
 logIn:()=>{issuedSessions++;throw Error('must not issue session in these tests')},fetchImpl:fakeUser};
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_USE_REGISTERED_CALLBACK:''}}).configured);
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_ALLOW_SHARED_CLIENT:''}}).configured);
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_REDIRECT_URI:origin+'/vkid-web/callback'}}).configured);
assert(!createVkIdWeb({...options,env:{...env,VK_OAUTH_CLIENT_ID:'other'}}).configured);
const publicWeb=createVkIdWeb(options),probeWeb=createVkIdWeb({...options,env:{...env,VKID_WEB_AUTH_VISIBLE:'',VKID_WEB_PROBE_ENABLED:'true'}});
assert(publicWeb.configured&&publicWeb.visible);assert(probeWeb.configured&&!probeWeb.visible);
let web=publicWeb;
const server=createServer(async(req,res)=>{
 const send=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 const ctx={rate(){},send,readBody:async req=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString());}};
 try{
  const url=new URL(req.url,'http://localhost');
  if(await web.handle(req,res,url,ctx))return;
  if(wall.matches(url.pathname)&&await wall.handle(req,res,url,ctx))return;
  send(res,{},404);
 }catch(e){send(res,{error:e.message},e.status||500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const cookie=(r,prefix)=>r.headers.getSetCookie().find(v=>v.startsWith(prefix+'=')&&v.split(';')[0].length>prefix.length+1)?.split(';')[0];
async function wallStart(){
 const r=await fetch(base+'/api/bots/vk/oauth/start',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 assert.equal(r.status,200);const u=new URL((await r.json()).authorizationUrl);wallChallenge=u.searchParams.get('code_challenge');
 assert.equal(u.searchParams.get('scope'),'wall');assert.equal(u.searchParams.get('redirect_uri'),callback);assert.match(u.searchParams.get('state'),/^[\w-]{43}$/);
 return {cookie:cookie(r,'__Host-poputi_vk_oauth_flow'),state:u.searchParams.get('state')};
}
function userStartFrom(r,url){
 const u=new URL(url);userChallenge=u.searchParams.get('code_challenge');userState=u.searchParams.get('state');
 assert.equal(u.searchParams.get('scope'),'vkid.personal_info');assert.equal(u.searchParams.get('redirect_uri'),callback);assert.match(userState,/^vkid_web_[\w-]{43}$/);
 const token=cookie(r,'poputi_vkid_oauth_v2');assert(token);
 assert.match(r.headers.getSetCookie().find(v=>v.startsWith(token)),/Path=\/api\/bots\/vk\/oauth\/callback; HttpOnly; Secure; SameSite=Lax/);
 return {cookie:token,state:userState};
}
async function publicStart(){
 const r=await fetch(base+'/vkid-web/start',{redirect:'manual'});assert.equal(r.status,303);return userStartFrom(r,r.headers.get('location'));
}
function callbackURL(state,code){
 return base+VK_OAUTH_CALLBACK+'?'+new URLSearchParams({state,code,device_id:'device-1'});
}
async function requestCallback(state,code,cookieValue,extra=''){
 return fetch(callbackURL(state,code)+extra,{headers:{cookie:cookieValue},redirect:'manual'});
}
async function probeStart(session,confirmed=true,requestOrigin=origin){
 return fetch(base+'/vkid-web/probe/start',{method:'POST',headers:{cookie:'session='+session,origin:requestOrigin,'content-type':'application/json','x-po-puti-session':'cookie'},body:JSON.stringify({confirmed})});
}
const counts=()=>[get('SELECT count(*) n FROM users').n,get('SELECT count(*) n FROM mini_accounts').n,get('SELECT count(*) n FROM privacy_consents').n,issuedSessions];
try{
 const before=counts(),ownerWall=await wallStart();
 let user=await publicStart();
 assert.equal((await requestCallback(user.state,userCode,ownerWall.cookie)).status,401,'user state cannot use wall cookie');
 assert.equal((await requestCallback(ownerWall.state,wallCode,user.cookie)).status,200,'wall rejects user cookie');assert.equal(wallCalls,0);
 assert.equal((await requestCallback(ownerWall.state,wallCode,ownerWall.cookie+'; '+user.cookie,'&state='+user.state)).status,401,'mixed duplicate states never hit wall');
 assert.equal(wallCalls,0);assert.equal(userCalls,0);
 user=await publicStart();
 assert.equal((await requestCallback('vkid_web_invalid',userCode,ownerWall.cookie+'; '+user.cookie)).status,401);
 assert.equal(userCalls,0);assert.equal(wallCalls,0);
 user=await publicStart();
 assert.equal((await fetch(base+'/vkid-web/callback?state='+user.state,{headers:{cookie:user.cookie}})).status,404,'alternate callback disabled');
 const wallDone=await requestCallback(ownerWall.state,wallCode,ownerWall.cookie+'; '+user.cookie);
 assert.equal(wallDone.status,303);assert.equal(wallDone.headers.get('location'),'/vk-connected');assert.equal(wallCalls,1);assert.equal(wallActivated,1);assert.equal(userCalls,0);
 const userDone=await requestCallback(user.state,userCode,ownerWall.cookie+'; '+user.cookie);
 assert.equal(userDone.status,303);assert.equal(userDone.headers.get('location'),'/vkid-web/finish');assert.equal(userCalls,2);
 assert(cookie(userDone,'poputi_vkid_complete_v2'));assert.equal(wallCalls,1);assert.equal(wallActivated,1);assert.deepEqual(counts(),before);
 assert.equal((await requestCallback(user.state,userCode,user.cookie)).status,401,'user callback replay');
 await requestCallback(ownerWall.state,wallCode,ownerWall.cookie);assert.equal(wallCalls,1,'wall callback replay');
 // Hidden diagnostics: strict existing local admin, explicit consent, no profile ID matching.
 web=probeWeb;
 assert.equal((await fetch(base+'/vkid-web/start',{redirect:'manual'})).status,404);
 assert.equal((await fetch(base+'/vkid-web/probe')).status,404);
 assert.equal((await fetch(base+'/vkid-web/probe',{headers:{cookie:'session=ordinary'}})).status,404);
 assert.equal((await fetch(base+'/vkid-web/probe',{headers:{cookie:'session=owner'}})).status,200);
 assert.equal((await probeStart('ordinary')).status,404);
 assert.equal((await probeStart('owner',false)).status,400);
 assert.equal((await probeStart('owner',true,'https://unrelated.test')).status,403);
 const probe=await probeStart('owner');assert.equal(probe.status,200);
 user=userStartFrom(probe,(await probe.json()).authorizationUrl);
 const result=await requestCallback(user.state,userCode,ownerWall.cookie+'; '+user.cookie);
 assert.equal(result.status,303);assert.equal(result.headers.get('location'),'/vkid-web/probe/result');
 const readback=cookie(result,'poputi_vkid_probe_result_v1');assert(readback);
 assert.match(result.headers.getSetCookie().find(v=>v.startsWith(readback)),/Path=\/vkid-web\/probe\/result; HttpOnly; Secure; SameSite=Lax/);
 assert.equal((await fetch(base+'/vkid-web/finish',{headers:{cookie:readback+'; session=owner'}})).status,404);
 const noSession=await fetch(base+'/vkid-web/probe/result',{headers:{cookie:readback}});assert.equal(noSession.status,200);assert(!(await noSession.text()).includes('VK ID подтвердил вход'));
 assert.equal((await fetch(base+'/vkid-web/probe/result',{headers:{cookie:readback+'; session=differentAdmin'}})).status,403);
 const success=await fetch(base+'/vkid-web/probe/result',{headers:{cookie:readback+'; session=owner'}});assert.equal(success.status,200);
 const html=await success.text();assert(html.includes('VK ID подтвердил вход'));assert(!html.includes('987654'));assert(!html.includes('synthetic-user-access'));assert(!html.includes('not-stored@example.test'));
 assert.equal((await fetch(base+'/vkid-web/probe/result',{headers:{cookie:readback+'; session=owner'}})).status,401,'one-time result readback');
 assert.equal(userCalls,4);assert.equal(wallCalls,1);assert.equal(wallActivated,1);assert.deepEqual(counts(),before);
 // Even disabled public VK ID cannot leak a marked user callback into wall OAuth.
 web=createVkIdWeb({...options,env:{...env,VKID_WEB_AUTH_ENABLED:''}});
 assert.equal((await requestCallback('vkid_web_malformed',wallCode,ownerWall.cookie)).status,404);assert.equal(wallCalls,1);
 console.log('PASS: existing registered callback demultiplexes real wall/user handlers, malformed/colliding/duplicate/replayed states fail closed, hidden admin probe returns one-time success with zero account/session changes');
}finally{await wall.stop();server.closeAllConnections();await new Promise(r=>server.close(r));db.close();await rm(root,{recursive:true,force:true});}
