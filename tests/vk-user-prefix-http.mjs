import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {isolatedServer} from './helpers/server.mjs';
const origin='https://vk-prefix-fixture.example',secret='vk-prefix-synthetic-secret';
const env={PUBLIC_ORIGIN:origin,VK_MINIAPP_ORIGIN:origin,VK_MINIAPP_ID:'54885524',VK_MINIAPP_USER_SECRET:secret};
const base='/vk-miniapp';
function launch(){
 const p=new URLSearchParams({vk_app_id:'54885524',vk_user_id:'1001',vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:'prefix-test'});
 p.sort();p.set('sign',createHmac('sha256',secret).update(p.toString()).digest('base64url'));
 return {provider:'vk',action:'create',initData:p.toString(),termsAccepted:true,vkDisclosureVersion:'vk-user-auth-v1'};
}
async function request(app,path,{data,token,header={}}={}){
 return fetch(app.base+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...header},
 body:data===undefined?undefined:JSON.stringify(data)});
}
let app=await isolatedServer({...env,VK_MINIAPP_USER_AUTH_ENABLED:''});
try{
 for(const path of ['/api/public-config','/styles.css','/privacy.html'])assert.equal((await request(app,base+path)).status,404);
 assert.equal((await request(app,'/api/public-config')).status,200);
}finally{await app.stop()}
app=await isolatedServer({...env,VK_MINIAPP_USER_AUTH_ENABLED:'true'});
try{
 const config=await request(app,base+'/api/public-config',{header:{origin}});
 assert.equal(config.status,200);const termsVersion=(await config.json()).privacy.policyVersion;
 assert.equal((await request(app,base+'/api/public-config',{header:{origin:'https://unrelated.example'}})).status,403);
 assert.equal((await request(app,base+'/styles.css')).status,200);
 const policy=await request(app,base+'/privacy.html');assert.equal(policy.status,200);assert.match(await policy.text(),/href="\/vk-miniapp\/styles.css"/);
 assert.equal((await request(app,base+'/vk-publication-privacy.html')).status,200);
 assert.equal((await request(app,base+'/api/admin/overview')).status,404);
 assert.equal((await request(app,base+'/api/bonus')).status,404);
 assert.equal((await request(app,base+'/api/bots/webhook/vk',{data:{}})).status,404);
 assert.equal((await request(app,base+'/api/mini-auth',{data:{provider:'max',action:'check'}})).status,400);
 assert.equal((await request(app,base+'/api/state')).status,401);
 const account=await request(app,base+'/api/mini-auth',{data:{...launch(),termsVersion},header:{origin}});
 assert.equal(account.status,200);const {token,user}=await account.json();
 assert(token&&user.id);
 assert.equal((await request(app,base+'/api/state',{token})).status,200);
 assert.equal((await request(app,'/api/state',{token})).status,200,'Root PWA API unchanged');
 assert.equal((await request(app,base+'/api/state',{token,header:{origin:'https://unrelated.example'}})).status,403);
 assert.equal((await request(app,base+'/api/state',{token,header:{'x-po-puti-session':'cookie'}})).status,400);
 assert.equal((await request(app,base+'/api/state',{header:{cookie:'poputi_session_v3='+token}})).status,401);
 const regular=await request(app,'/api/register',{data:{username:'ordinary_prefix_test',password:'isolated-password',termsAccepted:true}});
 assert.equal(regular.status,200);const other=(await regular.json()).token;
 assert.equal((await request(app,base+'/api/state',{token:other})).status,403);
 console.log('PASS: VK namespace gating, same-origin, user-only bearer, provider separation, policy and root API unchanged');
}finally{await app.stop()}
