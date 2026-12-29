import assert from 'node:assert/strict';
import {mkdtemp,readFile,lstat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createVkPublicationOAuth} from '../server/vk-publication-oauth.mjs';
import {createVkMiniApp} from '../server/vk-miniapp.mjs';
const root=await mkdtemp(join(tmpdir(),'poputi-vk-bridge-candidate-'));
const env={PUBLIC_ORIGIN:'https://vputipoputka.ru',VK_MINIAPP_ORIGIN:'https://api.vputipoputka.ru',VK_MINIAPP_ID:'54885524',VK_OAUTH_CLIENT_ID:'54973446',VK_GROUP_ID:'244253179',VK_MINIAPP_WALL_CANDIDATE_ENABLED:'true',VK_MINIAPP_WALL_VERIFY_POST_ID:'2',VK_MINIAPP_USER_AUTH_ENABLED:'true',VK_MINIAPP_USER_SECRET:'synthetic-user-secret'};
const key='synthetic-vk-user-token-'.repeat(3),candidateFile=join(root,'vk-publication-oauth','bridge-wall-candidate.json'),webFile=join(root,'vk-publication-oauth','credentials.env');
let now=Date.now(),activated=0,appId='54885524',groupAdmin=true,readback=true;const calls=[];
const life={clock:()=>now,run:()=>({changes:1}),get:()=>null};
async function fetcher(url,options){
 const method=new URL(url).pathname.split('/').pop(),p=Object.fromEntries(options.body);calls.push(method);
 assert.equal(p.access_token,key);
 let response;
 if(method==='users.get')response=[{id:91}];
 else if(method==='apps.get'){assert.equal(p.app_id,undefined);response={items:[{id:Number(appId)}]};}
 else if(method==='account.getAppPermissions')response=8192;
 else if(method==='groups.getById')response={groups:[{id:244253179,is_admin:groupAdmin?1:0}]};
 else if(method==='wall.get')response={items:[]};
 else if(method==='wall.getById'){assert.equal(p.posts,'-244253179_2');response={items:readback?[{owner_id:-244253179,id:2,text:'Synthetic welcome'}]:[]};}
 else assert.fail('Unexpected VK method '+method);
 return new Response(JSON.stringify({response}));
}
const oauth=await createVkPublicationOAuth(life,{env,dataDir:root,fetcher,onConnected:async()=>{activated++;}});
const mini=createVkMiniApp({oauth,env,clock:()=>now});
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://local');
 const send=(res,payload)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(payload));};
 try{if(!await mini.handle(req,res,url,{rate:()=>{},send,readBody:async req=>{const parts=[];for await(const p of req)parts.push(p);return JSON.parse(Buffer.concat(parts));}})){res.statusCode=404;res.end();}}
 catch(e){res.statusCode=e.status||500;send(res,{error:e.message});}
});
server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port;
const path='/vk-miniapp/wall-admin/';
async function nonce(){
 const r=await fetch(base+'/vk-miniapp/?wall-admin=1');assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/);
 const html=await r.text();assert(!html.includes(key));assert.match(html,/Диагностик|диагностик/);
 const config=JSON.parse(html.match(/id="miniapp-config" nonce="[^"]+">([^<]+)/)[1]);assert.equal(config.appId,54885524);assert.equal(config.connect,path+'connect');return config.nonce;
}
const post=(id,origin=env.VK_MINIAPP_ORIGIN)=>fetch(base+path+'connect',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({nonce:id,accessToken:key})});
try{
 const normal=await fetch(base+'/vk-miniapp/');assert.match(await normal.text(),/Открываем мини-приложение ВКонтакте/,'user-launch default remains intact');
 assert.equal(oauth.hasCredential(),false);
 const id=await nonce();
 assert.equal((await post(id,'https://evil.example')).status,403);
 const r=await post(id);assert.equal(r.status,200);const status=await r.json();assert.equal(status.candidateVerified,true);assert.equal(status.writeVerified,false);assert.equal(status.expiresAt,null);assert.equal(status.candidateValidUntil,now+30*60000);assert(!JSON.stringify(status).includes(key));
 assert.equal((await post(id)).status,409);
 assert.equal((await lstat(candidateFile)).mode&0o777,0o600);assert.equal(JSON.parse(await readFile(candidateFile,'utf8')).applicationId,'54885524');
 assert.equal(oauth.hasCredential(),false);assert.equal(activated,0);await assert.rejects(readFile(webFile),'No web credential file may be created by diagnostic');
 assert(!calls.some(x=>x==='wall.post'||x==='wall.edit'));
 appId='54973446';assert.equal((await post(await nonce())).status,403);assert.equal((await oauth.candidateStatus()).candidateVerified,false);
 appId='54885524';groupAdmin=false;assert.equal((await post(await nonce())).status,403);
 groupAdmin=true;readback=false;assert.equal((await post(await nonce())).status,403);
 readback=true;assert.equal((await post(await nonce())).status,200);
 now+=31*60000;await oauth.kick();assert.equal((await oauth.candidateStatus()).candidateVerified,false);await assert.rejects(readFile(candidateFile));
 assert.equal(activated,0);assert.equal(oauth.hasCredential(),false);
 const disabled=createVkMiniApp({oauth,env:{...env,VK_MINIAPP_WALL_CANDIDATE_ENABLED:'false'}});
 await assert.rejects(disabled.handle({method:'GET'}, {}, new URL('https://api.vputipoputka.ru'+path),{}),e=>e.status===503);
 console.log('PASS: independent VK MiniApp wall candidate, application/role/readback checks, origin and nonce, no activation, no token exposure and expiration');
}finally{server.close();await once(server,'close');await oauth.stop();await rm(root,{recursive:true,force:true});}
