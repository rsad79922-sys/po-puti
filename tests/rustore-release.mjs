import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {authentication,RuStoreApi,releasePlan,STORE_PACKAGE,downloadApk} from '../scripts/rustore-api.mjs';
import {decide,compatible,verifiedEvidence,planRelease,submitRelease,marker} from '../scripts/rustore-release.mjs';
import {distribution} from '../scripts/android-distribution.mjs';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=privateKey.export({format:'pem',type:'pkcs8'}),der=privateKey.export({format:'der',type:'pkcs8'}).toString('base64');
for(const input of [pem,pem.replaceAll('\n','\\n'),der]){
 const auth=authentication('test-key',input,'2026-01-01T00:00:00.000Z');
 assert(verify('RSA-SHA512',Buffer.from(auth.keyId+auth.timestamp),publicKey,Buffer.from(auth.signature,'base64')),'Standard API signature must interoperate');
}
assert.throws(()=>authentication('',''),/KEY_ID/);assert.throws(()=>authentication('key','not-a-key'),/PRIVATE_KEY/);
assert.throws(()=>new RuStoreApi({origin:'https://attacker.invalid'}));
let now=Date.now(),authCount=0,calls=[];
const fetcher=async(url,options)=>{
 calls.push({url,options});assert.equal(options.redirect,'error');
 if(url.endsWith('/auth/')){authCount++;assert(!options.headers['Public-Token']);return Response.json({code:'OK',body:{jwe:'ephemeral-test-token',ttl:900}})}
 assert.equal(options.headers['Public-Token'],'ephemeral-test-token');return Response.json({code:'OK',body:{content:[],totalPages:1}});
};
const client=new RuStoreApi({keyId:'test-key',privateKey:pem,now:()=>now,fetcher});
await client.versions();await client.versions();assert.equal(authCount,1);now+=751000;await client.versions();assert.equal(authCount,2);
const rejected=new RuStoreApi({keyId:'test-key',privateKey:pem,fetcher:async()=>Response.json({code:'FAIL',message:'DO_NOT_LEAK_PRIVATE_TOKEN'}, {status:403})});
await assert.rejects(rejected.versions(),e=>!e.message.includes('DO_NOT_LEAK')&&e.message.includes('403'));
let limitedCalls=0;const delays=[];
const rateLimited=new RuStoreApi({sleep:async ms=>delays.push(ms),fetcher:async()=>++limitedCalls===1?Response.json({code:'ERROR'},{status:429,headers:{'retry-after':'2'}}):Response.json({code:'OK',body:42})});
assert.equal(await rateLimited.request('/public/v1/demo',{method:'POST',authenticated:false,body:{name:'unit-fixture'}}),42);
assert.equal(limitedCalls,2);assert.deepEqual(delays,[2000]);
let alwaysLimited=0;const exhausted=new RuStoreApi({sleep:async()=>{},fetcher:async()=>{alwaysLimited++;return Response.json({code:'ERROR'},{status:429})}});
await assert.rejects(exhausted.request('/public/v1/demo',{authenticated:false}),/HTTP 429/);assert.equal(alwaysLimited,2,'Only one retry after an explicit HTTP 429; no network-error retry');
let quotaCalls=0;const quotaClient=new RuStoreApi({sleep:async()=>{throw Error('Must not immediately retry a moderation-slot quota')},fetcher:async()=>{quotaCalls++;return Response.json({code:'ERROR',message:'Превышен лимит одновременно модерируемых приложений. Дождитесь завершения модерации.'},{status:429})}});
await assert.rejects(quotaClient.request('/public/v1/demo',{authenticated:false}),/HTTP 429/);assert.equal(quotaCalls,1);
await assert.rejects(client.request('/public/x?redirect=https://attacker.invalid'));
for(const url of ['http://static.rustore.ru/a.apk','https://rustore.ru.evil.invalid/a.apk','https://user:pass@static.rustore.ru/a.apk','https://127.0.0.1/a.apk'])await assert.rejects(downloadApk(url,'/never-written'));
const sha='a'.repeat(40),other='b'.repeat(40),cert='c'.repeat(64);
const version=(code,status='ACTIVE',id=code)=>({versionId:id,versionCode:code,versionName:'1.3.0',versionStatus:status,publishType:'INSTANTLY'});
const plan=releasePlan([version(1)]);assert.equal(plan.nextVersionCode,12);assert.equal(releasePlan([version(18),version(25,'PREVIOUS_ACTIVE')]).nextVersionCode,26);
assert.throws(()=>releasePlan([version(1,'NEW_UNKNOWN_STATUS')]));
assert.throws(()=>releasePlan([version('invalid')]));
const build={...plan,...decide(plan,null,sha)};assert.equal(build.action,'build');assert.equal(build.versionCode,12);
const state={schema:1,package:STORE_PACKAGE,sourceSha:sha,versionCode:1,versionId:1};
assert.equal(decide(plan,state,sha).action,'current');assert.equal(decide(plan,state,other).action,'build');
for(const status of ['DRAFT','AUTO_CHECK','MODERATION','TAKEN_FOR_MODERATION','READY_FOR_PUBLICATION','PARTIAL_ACTIVE']){
 const p=releasePlan([version(1),version(12,status)]);
 assert.equal(decide(p,null,sha).action,'wait');
 assert.equal(decide(p,{...state,versionCode:12,versionId:12},other).action,'wait');
}
assert.throws(()=>decide(plan,{...state,versionId:99},sha));
const bad=releasePlan([version(1),version(12,'REJECTED_BY_MODERATOR')]);
assert.throws(()=>decide(bad,{...state,versionCode:12,versionId:12},sha));
assert.equal(decide(bad,{...state,versionCode:12,versionId:12},other).action,'build');
await assert.rejects(planRelease({sha,state,api:{versions:async()=>[version(1)],detail:async()=>({moderInfo:'other owner'})}}));
assert.equal((await planRelease({sha,state,api:{versions:async()=>[version(1)],detail:async()=>({moderInfo:marker(sha)})}})).action,'current');
const previous={package:STORE_PACKAGE,singleSigner:true,debuggable:false,versionCode:1,certificateSHA256:cert};
const candidate={...previous,versionCode:12,versionName:build.versionName,apkSHA256:'d'.repeat(64)};
assert(compatible(previous,candidate,build));
for(const change of [{package:'ru.poputi.app'},{debuggable:true},{singleSigner:false},{certificateSHA256:'f'.repeat(64)},{versionCode:11},{versionName:'0.0.1'}])assert.throws(()=>compatible(previous,{...candidate,...change},build));
assert.throws(()=>compatible({...previous,versionCode:2},candidate,build));
const evidence={sourceSha:sha,apkSHA256:candidate.apkSHA256,android15:true,android11:true,upgrade:true};
assert(verifiedEvidence(evidence,candidate,sha));
for(const change of [{sourceSha:other},{apkSHA256:'e'.repeat(64)},{android15:false},{android11:false},{upgrade:false},{upgrade:'true'}])assert.throws(()=>verifiedEvidence({...evidence,...change},candidate,sha));
const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');
const dir=await mkdtemp(tmpdir()+'/rustore-release-');
try{
 const apk=dir+'/candidate.apk';await writeFile(apk,'not-a-real-apk-unit-fixture');
 const requests=[],saved=[];
 const api={versions:async()=>[version(1)],request:async(path,options)=>{requests.push({path,options});return path.endsWith('/version')?42:null}};
 const result=await submitRelease({api,plan:build,previous,candidate,apk,save:async s=>saved.push(structuredClone(s))});
 assert.equal(result.phase,'submitted');assert.deepEqual(saved.map(s=>s.phase),['created','uploaded','submitted']);
 assert.deepEqual(requests.map(r=>r.path),[`/public/v1/application/${STORE_PACKAGE}/version`,`/public/v1/application/${STORE_PACKAGE}/version/42/apk?isMainApk=true&servicesType=Unknown`,`/public/v1/application/${STORE_PACKAGE}/version/42/commit?priorityUpdate=0`]);
 assert.equal(requests[0].options.body.publishType,'INSTANTLY');assert(!('fullDescription' in requests[0].options.body));assert(!('privacyDataTypes' in requests[0].options.body));
 assert(requests[1].options.body.get('file') instanceof File);
 await assert.rejects(submitRelease({api:{versions:async()=>[version(1),version(13,'DRAFT')]},plan:build,previous,candidate,apk,save:async()=>{throw Error('must not save')}}));
 const checkpoint=[];await assert.rejects(submitRelease({api:{...api,request:async(path)=>{if(path.endsWith('/version'))return 99;throw Error('transient upload failure')}},plan:build,previous,candidate,apk,save:async s=>checkpoint.push(structuredClone(s))}));
 assert.equal(checkpoint[0].versionId,99);assert.equal(checkpoint[0].phase,'created','Failed upload retains the created draft for safe recovery');
}finally{await rm(dir,{recursive:true,force:true})}
assert.equal(distribution().package,'ru.poputi.app');assert.equal(distribution('rustore').package,STORE_PACKAGE);assert.equal(distribution('rustore').namespace,'ru.poputi.app');assert.throws(()=>distribution('other'));
console.log('PASS: Console auth interoperability, token refresh, redaction, official hosts, version allocation, duplicate prevention, signing guards, inherited listing, upload/commit order and durable failure checkpoints');
