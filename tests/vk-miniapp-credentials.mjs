import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createVkPublicationOAuth} from '../server/vk-publication-oauth.mjs';
const root=await mkdtemp(join(tmpdir(),'poputi-mini-key-')),env={PUBLIC_ORIGIN:'https://app.test',VK_OAUTH_CLIENT_ID:'54885524',VK_GROUP_ID:'244253179'};
let now=Date.now(),activated=0,checked=0;const key='vk1.a.'+'private_fixture'.repeat(6),life={clock:()=>now,run:()=>({changes:1}),get:()=>null};
const options={env,dataDir:root,validate:async(token,group,options)=>{assert.equal(token,key);assert.equal(group,'244253179');assert.equal(options.applicationId,'54885524');checked++},fetcher:async()=>assert.fail('Mini App grant has no VK ID refresh token'),onConnected:async()=>{activated++}};
try{
 const manager=await createVkPublicationOAuth(life,options);
 await assert.rejects(manager.connectMiniApp(key,{expires:1}));assert.equal(checked,0);
 const expires=Math.floor(now/1000)+120;await manager.connectMiniApp(key,{expires});assert.equal(activated,1);assert.equal(manager.summary().expiresAt,expires*1000);assert.equal(await manager.accessToken(),key);
 await manager.stop();const restarted=await createVkPublicationOAuth(life,options);assert.equal(await restarted.accessToken(),key);assert.equal(activated,1);
 now=expires*1000+1;await restarted.kick();assert.equal(restarted.summary().connected,false);await assert.rejects(restarted.accessToken());await restarted.stop();
 const renewed=await createVkPublicationOAuth(life,options);await renewed.connectMiniApp(key);assert.equal(renewed.summary().expiresAt,null,'missing expiry is reported as unknown, never an invented future date');assert.equal(await renewed.accessToken(),key);await renewed.invalidate(key);assert.equal(renewed.summary().connected,false);await assert.rejects(renewed.accessToken());await renewed.stop();
 const invalidated=await createVkPublicationOAuth(life,options);assert.equal(invalidated.summary().connected,false);await assert.rejects(invalidated.accessToken());await invalidated.stop();
 console.log('PASS: provider Unix expiry, private restart persistence, unknown expiry reporting, expiry/revocation refusal and no incompatible refresh calls');
}finally{await rm(root,{recursive:true,force:true})}
