import assert from 'node:assert/strict';
import {mkdtemp,readFile,lstat,rm,symlink,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createVkPublicationOAuth,VK_OAUTH_CALLBACK} from '../server/vk-publication-oauth.mjs';
import {communityPublicationTransport} from '../server/community-publications-transport.mjs';
const root=await mkdtemp(join(tmpdir(),'poputi-vk-oauth-')),env={PUBLIC_ORIGIN:'https://app.example.test',VK_OAUTH_CLIENT_ID:'54885524',VK_GROUP_ID:'244253179'};
const accessA='vk2.a.'+'A'.repeat(64),accessB='vk2.a.'+'B'.repeat(64),refreshA='vk2.a.'+'R'.repeat(64),refreshB='vk2.a.'+'S'.repeat(64),authCode='vk2.code.'+'C'.repeat(64);
let now=Date.now(),connected=0,authCalls=0,refreshCalls=0,admin=true,expectedChallenge='',holdAuth=null,holdRefresh=null,refreshReject=false;
const life={clock:()=>now,run:()=>({changes:1}),get:()=>null};
async function fetcher(url,options){
 const u=new URL(url),p=Object.fromEntries(options.body);
 assert.equal(options.redirect,'error');
 if(u.hostname==='id.vk.com'){
  assert.equal(u.pathname,'/oauth2/auth');assert.equal(options.method,'POST');assert.equal(p.client_id,env.VK_OAUTH_CLIENT_ID);
  if(p.grant_type==='authorization_code'){
   authCalls++;assert.equal(p.code,authCode);assert.equal(p.device_id,'device-1');assert.equal(p.redirect_uri,env.PUBLIC_ORIGIN+VK_OAUTH_CALLBACK);
   assert.equal(createHash('sha256').update(p.code_verifier).digest('base64url'),expectedChallenge,'issuer verifies the PKCE challenge');
   if(holdAuth)await holdAuth;
   return new Response(JSON.stringify({access_token:accessA,refresh_token:refreshA,expires_in:3600,scope:'wall'}));
  }
  assert.equal(p.grant_type,'refresh_token');refreshCalls++;assert.equal(p.refresh_token,refreshA);assert.equal(p.device_id,'device-1');assert.equal(p.scope,'wall');
  if(holdRefresh)await holdRefresh;
  return new Response(JSON.stringify(refreshReject?{error:'invalid_grant'}:{access_token:accessB,refresh_token:refreshB,expires_in:3600,scope:'wall'}),{status:refreshReject?400:200});
 }
 assert.equal(u.hostname,'api.vk.com');assert.equal(p.access_token,accessA);
 const response={'users.get':[{id:123}],'account.getAppPermissions':8192,'groups.getById':{groups:[{id:244253179,is_admin:admin?1:0}]},'wall.get':{items:[]}}[u.pathname.split('/').at(-1)];
 assert.notEqual(response,undefined);return new Response(JSON.stringify({response}));
}
async function request(manager,path,{method='GET',cookie='',body={}}={}){
 const req={method,headers:{cookie},socket:{remoteAddress:'127.0.0.1'}},res={headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v},writeHead(code,headers){this.status=code;Object.entries(headers||{}).forEach(([k,v])=>this.setHeader(k,v))},end(text=''){this.body=text}};
 const handled=await manager.handle(req,res,new URL(path,env.PUBLIC_ORIGIN),{readBody:async()=>body,rate:()=>{},send:(out,value)=>{out.setHeader('content-type','application/json');out.end(JSON.stringify(value))}});
 return {...res,handled,json:()=>JSON.parse(res.body)};
}
async function begin(manager){const r=await request(manager,'/api/bots/vk/oauth/start',{method:'POST'}),data=r.json(),u=new URL(data.authorizationUrl);expectedChallenge=u.searchParams.get('code_challenge');return {r,u,cookie:r.headers['set-cookie'].split(';')[0]};}
function callbackURL(u){const callback=new URL(env.PUBLIC_ORIGIN+VK_OAUTH_CALLBACK);callback.searchParams.set('state',u.searchParams.get('state'));callback.searchParams.set('code',authCode);callback.searchParams.set('device_id','device-1');return callback.href;}
try{
 const disabled=await createVkPublicationOAuth(life,{env:{},dataDir:join(root,'disabled')});assert.equal(disabled.configured,false);await assert.rejects(access(join(root,'disabled')));
 const manager=await createVkPublicationOAuth(life,{env,dataDir:join(root,'active'),fetcher,onConnected:async()=>{connected++}});
 const landing=await request(manager,'/vk-connect');assert.equal(landing.headers['cache-control'],'no-store');assert.equal(landing.headers['referrer-policy'],'no-referrer');assert.match(landing.headers['content-security-policy'],/frame-ancestors 'none'/);assert(landing.body.includes('Подключить ВКонтакте'));
 const {r,u,cookie}=await begin(manager);
 assert.equal(u.origin,'https://id.vk.com');assert.equal(u.searchParams.get('response_type'),'code');assert.equal(u.searchParams.get('scope'),'wall');assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('redirect_uri'),env.PUBLIC_ORIGIN+VK_OAUTH_CALLBACK);assert(!u.searchParams.has('code_verifier'));
 assert.match(r.headers['set-cookie'],/^__Host-/);for(const attr of ['HttpOnly','Secure','SameSite=Lax','Path=/'])assert(r.headers['set-cookie'].includes(attr));
 const bad=new URL(callbackURL(u));bad.searchParams.set('state','x'.repeat(43));
 await request(manager,bad.href,{cookie});await request(manager,callbackURL(u));assert.equal(authCalls,0,'wrong state or missing browser cookie cannot exchange a code');
 let releaseAuth;holdAuth=new Promise(resolve=>{releaseAuth=resolve});
 const first=request(manager,callbackURL(u),{cookie});
 while(!authCalls)await new Promise(resolve=>setTimeout(resolve,5));
 const racing=await request(manager,callbackURL(u),{cookie});assert.notEqual(racing.status,303);assert.equal(authCalls,1,'parallel callbacks cannot exchange one code twice');releaseAuth();holdAuth=null;
 const done=await first;assert.equal(done.status,303);assert.equal(done.headers.location,'/vk-connected');assert.equal(connected,1);
 await request(manager,callbackURL(u),{cookie});assert.equal(authCalls,1,'completed callback cannot be replayed');
 assert.equal(await manager.accessToken(),accessA);assert.equal((await request(manager,'/api/bots/vk/oauth/start',{method:'POST'})).json().connected,true);
 const status=(await request(manager,'/api/bots/vk/oauth/status')).body;for(const secret of [accessA,refreshA,authCode])assert(!status.includes(secret));
 const credential=join(root,'active','vk-publication-oauth','credentials.env');assert.equal((await lstat(credential)).mode&0o077,0);assert.equal((await lstat(join(root,'active','vk-publication-oauth'))).mode&0o077,0);assert(!(await readFile(credential,'utf8')).includes(accessA));
 now+=3400_000;let releaseRefresh;holdRefresh=new Promise(resolve=>{releaseRefresh=resolve});
 const requests=Array.from({length:8},()=>manager.accessToken());while(!refreshCalls)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(refreshCalls,1,'concurrent sends share one refresh');releaseRefresh();holdRefresh=null;assert((await Promise.all(requests)).every(t=>t===accessB));
 const restarted=await createVkPublicationOAuth(life,{env,dataDir:join(root,'active'),fetcher});assert.equal(await restarted.accessToken(),accessB,'rotated credentials survive restart');
 let invalidated=0;const transport=communityPublicationTransport({getVkToken:()=>manager.accessToken(),onVkAuthFailure:()=>{invalidated++},fetcher:async()=>new Response(JSON.stringify({error:{error_code:5,error_msg:'secret '+accessB}}))});
 const result=await transport.create({id:'a'.repeat(32),platform:'vk',target:'-244253179'},{text:'real fixture',buttons:[]});assert.equal(invalidated,1);assert.equal(result.code,'vk_authorization_required');assert.equal(result.retry,true);assert.equal(result.ambiguous,false);assert(!JSON.stringify(result).includes(accessB));
 await manager.stop();await restarted.stop();
 const recovery=await createVkPublicationOAuth(life,{env,dataDir:join(root,'recovery'),fetcher,onConnected:async()=>{throw Error('sensitive '+accessA)}});const recovering=await begin(recovery);await request(recovery,callbackURL(recovering.u),{cookie:recovering.cookie});assert.equal(recovery.summary().lastError,'vk_oauth_activation_failed');await recovery.stop();
 const beforeRecoveryAuthCalls=authCalls;let recovered=0;const recoveredManager=await createVkPublicationOAuth(life,{env,dataDir:join(root,'recovery'),fetcher,onConnected:async()=>{recovered++}});await recoveredManager.kick();assert.equal(recovered,1);assert.equal(authCalls,beforeRecoveryAuthCalls,'restart finishes pending activation without asking VK for another code');assert.equal(await recoveredManager.accessToken(),accessA);await recoveredManager.stop();
 const failure=await createVkPublicationOAuth(life,{env,dataDir:join(root,'refresh-failure'),fetcher});const failing=await begin(failure);await request(failure,callbackURL(failing.u),{cookie:failing.cookie});now+=3400_000;refreshReject=true;assert.equal(await failure.accessToken(),accessA,'a still-valid access token remains usable after refresh rejection');assert.equal(failure.summary().connected,false);assert.equal(failure.summary().lastError,'vk_oauth_reauthorization_required');now+=201000;await assert.rejects(failure.accessToken(),e=>e.oauthCode==='vk_oauth_reauthorization_required');refreshReject=false;await failure.stop();
 admin=false;const denied=await createVkPublicationOAuth(life,{env,dataDir:join(root,'denied'),fetcher,onConnected:async()=>assert.fail('non-admin connected')});const d=await begin(denied);await request(denied,callbackURL(d.u),{cookie:d.cookie});assert.equal(denied.summary().connected,false);assert.equal(denied.summary().lastError,'vk_community_admin_rights_required');await assert.rejects(access(join(root,'denied','vk-publication-oauth','credentials.env')));await denied.stop();admin=true;
 const bounded=await createVkPublicationOAuth(life,{env,dataDir:join(root,'bounded'),fetcher});await Promise.all(Array.from({length:32},()=>request(bounded,'/api/bots/vk/oauth/start',{method:'POST'})));await assert.rejects(request(bounded,'/api/bots/vk/oauth/start',{method:'POST'}),e=>e.status===429);now+=901000;await begin(bounded);await bounded.stop();
 const links=await createVkPublicationOAuth(life,{env,dataDir:join(root,'links'),fetcher});await symlink(credential,join(root,'links','vk-publication-oauth','credentials.env'));const unsafe=await createVkPublicationOAuth(life,{env,dataDir:join(root,'links'),fetcher});assert.equal(unsafe.configured,false,'unsafe credential storage disables OAuth without crashing the main app');assert.equal(unsafe.summary().lastError,'vk_oauth_storage_permissions');await assert.rejects(unsafe.accessToken());await unsafe.stop();await links.stop();
 const faulty=await createVkPublicationOAuth({...life,run:()=>{throw Error('database unavailable')}},{env,dataDir:join(root,'metadata-failure'),fetcher});assert.equal(faulty.configured,false);await faulty.kick();await faulty.stop();
 console.log('PASS: VK server PKCE/state/cookie/replay and race checks, community-admin validation, private atomic credentials, bounded flow storage, shared refresh rotation/restart and secret-free dynamic publication errors');
}finally{await rm(root,{recursive:true,force:true})}
