import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createVkMiniApp} from '../server/vk-miniapp.mjs';
const env={VK_MINIAPP_USER_PROBE_ENABLED:'true',VK_MINIAPP_USER_AUTH_ENABLED:'false',VK_MINIAPP_USER_SECRET:'isolated_fixture_secret',VK_MINIAPP_ID:'54885524',VK_OAUTH_CLIENT_ID:'54973446',VK_MINIAPP_ORIGIN:'https://api.vputipoputka.ru',PUBLIC_ORIGIN:'https://vputipoputka.ru'};
const now=1800000000000;
function launch(ts=now/1000,id='54885524'){
 const fields=new URLSearchParams({vk_app_id:id,vk_ts:String(ts),vk_user_id:'12345'});
 fields.sort();fields.set('sign',createHmac('sha256',env.VK_MINIAPP_USER_SECRET).update(fields.toString()).digest('base64url'));
 return fields.toString();
}
const app=createVkMiniApp({oauth:{configured:true},env,clock:()=>now});
async function req(method,path,body={},origin=env.VK_MINIAPP_ORIGIN,instance=app){
 let output,headers=new Map(),rates=0;
 const res={setHeader:(k,v)=>headers.set(k,v),removeHeader:k=>headers.delete(k),end:v=>output=v};
 try {
  const handled=await instance.handle({method,headers:{origin,'content-type':'application/json'}},res,new URL(path,env.VK_MINIAPP_ORIGIN),{readBody:async()=>body,send:(_,v)=>output=v,rate:()=>rates++});
  return {handled,output,headers,rates,status:200}
 }catch(e){return {status:e.status,output:e.message,headers,rates}}
}
const path='/vk-miniapp/user-probe';
const page=await req('GET','/vk-miniapp/?'+launch());
assert.match(page.output,/Проверка запуска ВКонтакте/);
assert(!page.output.includes(launch()));assert(!page.output.includes(env.VK_MINIAPP_USER_SECRET));
assert.equal(page.headers.get('cache-control'),'no-store');
assert.equal((await req('GET',path+'.js')).status,200);
const good=await req('POST',path,{initData:launch()});
assert.deepEqual(good.output,{ok:true});assert.equal(good.rates,1);
for(const value of [launch(now/1000-301),launch(now/1000,'54'),launch().replace('12345','12346'),launch()+'&vk_user_id=12345','',undefined])assert.equal((await req('POST',path,{initData:value})).status,403);
assert.equal((await req('POST',path,{initData:launch()},'https://evil.example')).status,403);
assert.equal((await req('GET',path)).status,405);
const disabled=createVkMiniApp({oauth:{configured:true},env:{...env,VK_MINIAPP_USER_PROBE_ENABLED:'false'},clock:()=>now});
assert.equal((await req('POST',path,{initData:launch()},env.VK_MINIAPP_ORIGIN,disabled)).status,404);
const publicApp=createVkMiniApp({oauth:{configured:true},env:{...env,VK_MINIAPP_USER_AUTH_ENABLED:'true'},clock:()=>now});
assert.equal((await req('POST',path,{initData:launch()},env.VK_MINIAPP_ORIGIN,publicApp)).status,404);
console.log('PASS: VK read-only launch probe, signature, timestamp, duplicate, origin, flags and no sensitive echo');
