import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createVkIdWeb} from '../server/vkid-web.mjs';
import {createAccountLinks} from '../server/account-links.mjs';
import {isolatedServer} from './helpers/server.mjs';

const origin='https://vkid-web-synthetic.example',callback=origin+'/vkid-web/callback',
 env={PUBLIC_ORIGIN:origin,VKID_WEB_AUTH_ENABLED:'true',VKID_WEB_AUTH_VISIBLE:'true',VKID_WEB_CLIENT_ID:'54973446',VKID_WEB_REDIRECT_URI:callback,
 VK_OAUTH_CLIENT_ID:'54973446',VKID_WEB_ALLOW_SHARED_CLIENT:'true'};
let app=await isolatedServer({...env,VKID_WEB_AUTH_ENABLED:''});
try{
 const config=await(await fetch(app.base+'/api/email-auth/config')).json();assert(!config.vkidWeb);
 assert.equal((await fetch(app.base+'/vkid-web/start',{redirect:'manual'})).status,404);
}finally{await app.stop()}
app=await isolatedServer({...env,VKID_WEB_ALLOW_SHARED_CLIENT:''});
try{
 const config=await(await fetch(app.base+'/api/email-auth/config')).json();assert(!config.vkidWeb,'reuse must be explicit');
 assert.equal((await fetch(app.base+'/vkid-web/start',{redirect:'manual'})).status,404);
}finally{await app.stop()}
app=await isolatedServer({...env,VKID_WEB_AUTH_VISIBLE:''});
try{
 const config=await(await fetch(app.base+'/api/email-auth/config')).json();assert(!config.vkidWeb,'enabled but hidden');
 assert.equal((await fetch(app.base+'/vkid-web/start',{redirect:'manual'})).status,404);
}finally{await app.stop()}
app=await isolatedServer({...env,VKID_WEB_AUTH_VISIBLE:'',VKID_WEB_PROBE_ENABLED:'true',VKID_WEB_USE_REGISTERED_CALLBACK:'true',VKID_WEB_REDIRECT_URI:origin+'/api/bots/vk/oauth/callback'});
try{
 const config=await(await fetch(app.base+'/api/email-auth/config')).json();assert(!config.vkidWeb);
 assert.equal((await fetch(app.base+'/vkid-web/probe')).status,404,'diagnostic requires existing administrator');
 assert.equal((await fetch(app.base+'/api/bots/vk/oauth/callback?state=vkid_web_malformed',{redirect:'manual'})).status,401,'real dispatcher catches marked shared callback');
}finally{await app.stop()}
app=await isolatedServer(env);
try{
 const config=await(await fetch(app.base+'/api/email-auth/config')).json();assert.equal(config.vkidWeb,true);
 const start=await fetch(app.base+'/vkid-web/start',{redirect:'manual'});
 assert.equal(start.status,303);const target=new URL(start.headers.get('location'));assert.equal(target.origin,'https://id.vk.com');
 assert.equal(target.searchParams.get('client_id'),'54973446');
 assert.equal(target.searchParams.get('scope'),'vkid.personal_info');assert.equal(target.searchParams.get('redirect_uri'),callback);
 // No network access to VK: the fixture never follows this redirect.
}finally{await app.stop()}
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires INTEGER); CREATE TABLE account_deletions(user_id TEXT); CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,salt TEXT,hash TEXT,name TEXT,role TEXT,created INTEGER,blocked_at INTEGER);
 CREATE TABLE mini_accounts(provider TEXT,external TEXT,user_id TEXT,PRIMARY KEY(provider,external),UNIQUE(provider,user_id));
 CREATE TABLE privacy_consents(user_id TEXT,category TEXT,version TEXT,granted INTEGER,updated_at INTEGER,PRIMARY KEY(user_id,category));`);
const get=(sql,...args)=>db.prepare(sql).get(...args),run=(sql,...args)=>db.prepare(sql).run(...args);
const tx=fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
run("INSERT INTO users VALUES('existing','driver','salt','password','Old profile','user',0,NULL)");
run("INSERT INTO users VALUES('max_user','mini_max','salt','unknown','MAX only','user',0,NULL)");
run("INSERT INTO mini_accounts VALUES('max','777','max_user')");
let clock=1800000000000,calls=0,expectedChallenge='',expectedState='',userId=41,mode='';
const fakeFetch=async(url,options)=>{
 calls++;const u=new URL(url),q=u.searchParams,body=options.body;
 assert.equal(u.origin,'https://id.vk.com');assert.equal(options.method,'POST');assert.equal(options.redirect,'error');
 if(u.pathname==='/oauth2/auth'){
  assert.equal(q.get('client_id'),env.VKID_WEB_CLIENT_ID);assert.equal(q.get('redirect_uri'),callback);
  assert.equal(q.get('grant_type'),'authorization_code');assert.equal(q.get('state'),expectedState);
  assert(!q.has('client_secret')&&!q.has('service_token')&&!body.has('client_secret')&&!body.has('service_token'),'no publication credentials');
  assert.equal(q.get('device_id'),'synthetic-device');assert.equal(body.get('code'),'synthetic-code');
  assert.equal(createHash('sha256').update(q.get('code_verifier')).digest('base64url'),expectedChallenge);
  return new Response(JSON.stringify({access_token:'synthetic-access',refresh_token:'never-store-refresh',id_token:'never-store-id',
   token_type:'Bearer',expires_in:3600,state:mode==='state'?'bad':expectedState,user_id:userId,
   scope:mode==='scope'?'vkid.personal_info wall':'vkid.personal_info'}),{status:200});
 }
 assert.equal(u.pathname,'/oauth2/user_info');assert.equal(q.get('client_id'),env.VKID_WEB_CLIENT_ID);
 assert.equal(body.get('access_token'),'synthetic-access');
 return new Response(JSON.stringify({user:{user_id:String(mode==='mismatch'?userId+1:userId),email:'same@example.test',first_name:'Old profile'}}),{status:200});
};
const codeFail=(message,status)=>Object.assign(Error(message),{status});
run("INSERT INTO users VALUES('code_source','code_driver','salt','password','Code source','user',0,NULL)");
const codeHash='a'.repeat(64);run('INSERT INTO sessions VALUES(?,?,?)',codeHash,'code_source',clock+3600000);
const accountLinks=createAccountLinks({db,get,run,tx,clock:()=>clock,fail:codeFail,unavailable:()=>false,env:{...env,ACCOUNT_LINK_CODES_ENABLED:'true'}});
const options={env,get,run,tx,clock:()=>clock,fail:codeFail,accountLinks,
 unavailable:()=>false,byEmail:()=>get("SELECT * FROM users WHERE id='existing'"),hash:async p=>p,policy:()=>'terms-v8',
 actorOf:req=>{const x=String(req.headers.cookie||'').match(/(?:^|; )session=(existing|max_user)/)?.[1];return x?get('SELECT * FROM users WHERE id=?',x):null;},
 logIn:(u,req,res)=>{res.setHeader('set-cookie','session='+u.id+'; Path=/; HttpOnly; Secure');return {user:{id:u.id,role:u.role,username:u.username},token:'must-not-return'};},fetchImpl:fakeFetch};
assert(!createVkIdWeb({...options,env:{...env,VK_MINIAPP_ID:env.VKID_WEB_CLIENT_ID}}).configured);
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_ALLOW_SHARED_CLIENT:''}}).configured);
assert(createVkIdWeb(options).configured);
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_CLIENT_ID:'1111',VK_OAUTH_CLIENT_ID:'1111'}}).configured);
assert(!createVkIdWeb({...options,env:{...env,VKID_WEB_REDIRECT_URI:origin+'/other'}}).configured);
const web=createVkIdWeb(options);
const server=createServer(async(req,res)=>{
 const send=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 try{
  const result=await web.handle(req,res,new URL(req.url,'http://localhost'),{rate(){},send,readBody:async req=>{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString());}});
  if(!result)send(res,{},404);
 }catch(e){send(res,{error:e.message},e.status||500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const cookie=r=>r.headers.getSetCookie().find(v=>/^poputi_vkid_(?:oauth|complete)_v2=[\w-]{43};/.test(v))?.split(';')[0];
async function start(){
 const r=await fetch(base+'/vkid-web/start',{redirect:'manual'});assert.equal(r.status,303);
 const url=new URL(r.headers.get('location'));assert.equal(url.origin,'https://id.vk.com');assert.equal(url.pathname,'/authorize');
 const q=url.searchParams;assert.equal(q.get('scope'),'vkid.personal_info');assert.equal(q.get('response_type'),'code');assert.equal(q.get('code_challenge_method'),'S256');
 expectedChallenge=q.get('code_challenge');expectedState=q.get('state');
 assert.equal(expectedChallenge.length,43);assert.match(expectedState,/^vkid_web_[\w-]{43}$/);
 assert.match(r.headers.getSetCookie()[0],/HttpOnly; Secure; SameSite=Lax/);
 return {cookie:cookie(r),state:expectedState};
}
async function cb(flow,state=flow.state){
 return fetch(base+'/vkid-web/callback?'+new URLSearchParams({code:'synthetic-code',device_id:'synthetic-device',state}),{headers:{cookie:flow.cookie},redirect:'manual'});
}
async function complete(flow,data,session='',requestOrigin=origin){
 return fetch(base+'/vkid-web/finish',{method:'POST',headers:{cookie:flow+(session?'; session='+session:''),origin:requestOrigin,'content-type':'application/json','x-po-puti-session':'cookie'},body:JSON.stringify(data)});
}
const consent={consent:true,disclosureVersion:'vkid-web-auth-v1'};
try{
 let flow=await start();assert.equal((await cb(flow,'tampered')).status,401);assert.equal(calls,0);
 flow=await start();clock+=300001;assert.equal((await cb(flow)).status,401);assert.equal(calls,0);
 mode='mismatch';flow=await start();assert.equal((await cb(flow)).status,502);
 mode='state';flow=await start();assert.equal((await cb(flow)).status,502);
 mode='scope';flow=await start();assert.equal((await cb(flow)).status,502);
 mode='';flow=await start();let response=await cb(flow);assert.equal(response.status,303);
 assert.equal(response.headers.get('location'),'/vkid-web/finish');const done=cookie(response);assert.notEqual(done,flow.cookie);
 assert.equal((await cb(flow)).status,401,'callback replay');
 assert.equal(get("SELECT count(*) n FROM mini_accounts WHERE provider='vkid_web'").n,0,'callback must not create profile');
 const page=await fetch(base+'/vkid-web/finish',{headers:{cookie:done}});assert.equal(page.status,200);
 const html=await page.text();assert(html.includes('Создать профиль'));assert(!html.includes('synthetic-access'));
 assert.equal((await complete(done,{action:'create',...consent,termsVersion:'terms-v8'})).status,401);
 assert.equal((await complete(done,{action:'create',...consent,termsAccepted:true,termsVersion:'wrong'})).status,401);
 assert.equal((await complete(done,{action:'create',...consent,termsAccepted:true,termsVersion:'terms-v8'},'','https://unrelated.example')).status,403);
 response=await complete(done,{action:'create',...consent,termsAccepted:true,termsVersion:'terms-v8'});assert.equal(response.status,200);
 const result=await response.json();assert(!result.token);const id=result.user.id;
 assert.equal(get("SELECT user_id FROM mini_accounts WHERE provider='vkid_web' AND external='41'").user_id,id);
 assert.equal(get("SELECT version FROM privacy_consents WHERE category='vkid_web_auth' AND user_id=?",id).version,'vkid-web-auth-v1');
 assert.equal((await complete(done,{action:'login'})).status,401,'completion replay');
 flow=await start();response=await cb(flow);assert.equal(response.status,303);
 let next=cookie(response);
 assert.equal((await complete(next,{action:'login'},'existing')).status,401,'cannot overwrite a different current session');
 response=await complete(next,{action:'login'});assert.equal(response.status,200);assert.equal((await response.json()).user.id,id);
 // Explicit binding to current password-less MAX account, not inferred from VK ID.
 userId=777;flow=await start();response=await cb(flow);next=cookie(response);
 assert.equal(get("SELECT count(*) n FROM mini_accounts WHERE provider='vkid_web' AND external='777'").n,0);
 assert.equal((await complete(next,{action:'linkCurrent',...consent})).status,401);
 response=await complete(next,{action:'linkCurrent',...consent},'max_user');assert.equal(response.status,200);
 assert.equal((await response.json()).user.id,'max_user');
 // Explicit password proof, never merge from returned email/name.
 userId=42;flow=await start();response=await cb(flow);next=cookie(response);
 assert.equal((await complete(next,{action:'linkPassword',...consent,login:'driver',password:'wrong'})).status,401);
 response=await complete(next,{action:'linkPassword',...consent,login:'driver',password:'password'});assert.equal(response.status,200);
 assert.equal((await response.json()).user.id,'existing');
 // A code generated by a live, ordinary source session binds a new verified web VK ID.
 userId=43;flow=await start();response=await cb(flow);next=cookie(response);
 const code=accountLinks.issue({id:'code_source'},codeHash,'vkid_web',true).code;
 const codePage=await fetch(base+'/vkid-web/finish',{headers:{cookie:next}});assert((await codePage.text()).includes('Привязать VK ID по коду'));
 assert.equal((await complete(next,{action:'linkCode',...consent,linkCode:code,consent:false})).status,401);
 response=await complete(next,{action:'linkCode',...consent,linkCode:code});assert.equal(response.status,200);assert.equal((await response.json()).user.id,'code_source');
 assert.equal(get("SELECT user_id FROM mini_accounts WHERE provider='vkid_web' AND external='43'").user_id,'code_source');
 assert.equal(get('SELECT count(*) n FROM account_link_codes').n,0);
 console.log('PASS: VK ID web OAuth 2.1 PKCE, state/cookie/replay/expiry, verified account ID, versioned consent and explicit binding, no real provider requests');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));db.close();}
