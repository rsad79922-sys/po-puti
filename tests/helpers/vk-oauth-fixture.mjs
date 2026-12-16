import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {roadFixture} from './road.mjs';
export async function vkOAuthFixture(origin='https://app.example.test',{miniApp=false}={}){
 const dir=await mkdtemp(join(tmpdir(),'poputi-oauth-http-')),road=await roadFixture(),posts=new Map(),calls=[];
 const token='vk2.a.'+'fixture_access'.repeat(6),refresh='vk2.a.'+'fixture_refresh'.repeat(6),code='vk2.a.'+'fixture_code'.repeat(6);
 let challenge='',base='',child=null,output='',db=null,sequence=0,admin=true,applicationId=54885524,authFailure=false;
 const provider=http.createServer(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);const body=Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));const method=req.url.split('/').at(-1);calls.push({method,body});let response;
  if(req.url==='/oauth/token'){
   assert.equal(body.grant_type,'authorization_code');assert.equal(body.client_id,'54885524');assert.equal(body.code,code);assert.equal(body.device_id,'browser-device');assert.equal(body.redirect_uri,origin+'/api/bots/vk/oauth/callback');assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),challenge);
   res.setHeader('content-type','application/json');res.end(JSON.stringify({access_token:token,refresh_token:refresh,expires_in:3600,scope:'wall'}));return;
  }
  assert.equal(body.access_token,token);
  if(method==='users.get'&&authFailure){res.setHeader('content-type','application/json');res.end(JSON.stringify({error:{error_code:5,error_msg:'User authorization failed: access_token was given to another IP address 192.0.2.41 '+token}}));return;}
  if(method==='users.get')response=[{id:1234}];
  else if(method==='apps.get')response={items:[{id:applicationId}]};
  else if(method==='account.getAppPermissions')response=8192;
  else if(method==='groups.getById')response={groups:[{id:123456,is_admin:admin?1:0}]};
  else if(method==='wall.get')response={items:[...posts.values()]};
  else if(method==='wall.getById')response=[posts.get(body.posts.split('_').at(-1))].filter(Boolean);
  else if(method==='wall.post'){const existing=[...posts.values()].find(p=>p.guid===body.guid),id=existing?.id||++sequence;if(!existing)posts.set(String(id),{id,owner_id:Number(body.owner_id),from_id:Number(body.owner_id),text:body.message,guid:body.guid});response={post_id:id};}
  else if(method==='wall.edit'){const post=posts.get(String(body.post_id));assert(post);post.text=body.message;response=1;}
  else assert.fail('Unexpected VK fixture method '+method);
  res.setHeader('content-type','application/json');res.end(JSON.stringify({response}));
 });provider.listen(0,'127.0.0.1');await once(provider,'listening');
 const env={...process.env,...road.env,DATA_DIR:dir,HOST:'127.0.0.1',PORT:'0',PUBLIC_ORIGIN:origin,VK_OAUTH_CLIENT_ID:'54885524',VK_PUBLICATION_GROUP_ID:'123456',VK_BOT_TOKEN:'',VK_WALL_TOKEN:'',TELEGRAM_BOT_TOKEN:'',VK_OAUTH_FIXTURE_ORIGIN:'http://127.0.0.1:'+provider.address().port,EMAIL_AUTH_ENABLED:'0',VK_MINIAPP_ID:miniApp?'54885524':'',VK_MINIAPP_ORIGIN:miniApp?origin:''};
 async function stopChild(){if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await once(child,'exit')}child=null;}
 async function start(extra={}){
  child=spawn(process.execPath,['--import','./tests/helpers/vk-oauth-network.mjs','server/server.mjs'],{env:{...env,...extra},stdio:['ignore','pipe','pipe']});child.stderr.on('data',c=>output+=c);
  base=await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('OAuth fixture startup timeout: '+output)),10000);child.once('exit',()=>{clearTimeout(t);reject(Error(output))});child.stdout.on('data',c=>{const m=String(c).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(t);resolve(m[0])}})});
 }
 async function api(path,actor,data){const r=await fetch(base+'/api'+path,{method:data===undefined?'GET':'POST',headers:{...(actor?{authorization:'Bearer '+actor.token}:{}),...(data===undefined?{}:{'content-type':'application/json'})},...(data===undefined?{}:{body:JSON.stringify(data)})}),value=await r.json();assert.equal(r.status,200,JSON.stringify(value));return value;}
 async function wait(fn){const since=Date.now();while(!fn()){if(Date.now()-since>18000)throw Error('OAuth publication timeout: '+output);await new Promise(r=>setTimeout(r,30));}}
 try{
  await start();db=new DatabaseSync(join(dir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
  return {dir,origin,posts,calls,code,token,get base(){return base},get db(){return db},api,wait,setChallenge:value=>{challenge=value},setAdmin:value=>{admin=value},setAuthFailure:value=>{authFailure=value},setApplicationId:value=>{applicationId=value},async restart(rideId){await stopChild();await start(rideId?{VK_OAUTH_VERIFY_RIDE_ID:rideId}:{})},
   async createRide(actor){const day=new Date(Date.now()+4*86400000).toISOString().slice(0,10);return api('/rides',actor,{from:'Нефтекамск',to:'Ижевск',date:day,time:'09:00',seats:3,price:500,car:'Lada Vesta',departureAt:day+'T09:00:00+05:00',estimatedDurationMinutes:120})},
   async stop(){await stopChild();db?.close();provider.closeAllConnections();await new Promise(r=>provider.close(r));await road.stop();await rm(dir,{recursive:true,force:true})}};
 }catch(e){await stopChild();db?.close();provider.closeAllConnections();await new Promise(r=>provider.close(r));await road.stop();await rm(dir,{recursive:true,force:true});throw e;}
}
