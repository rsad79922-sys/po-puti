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

const oldSha='e3bdbd415961e87fba115d5b2904615195d62398',latestSha='264a79d5ed8c581cdf4029782b5e09b2fcd3e891';
const oldDraft={schema:1,package:STORE_PACKAGE,sourceSha:oldSha,versionCode:12,versionId:2065052980,phase:'uploaded',tested:true,apkSHA256:'e'.repeat(64)};
const active=version(1,'ACTIVE',2065012870);
const existing=version(12,'DRAFT',2065052980);
const proof={packages:[{apkUid:'2026/12/8/bb/7aca0f0f-5fe6-47cf-9d0c-c2c4490e22ba.zip',size:9786002}],privacyDataTypes:['contacts'],privacyExplanation:'Original declaration'};
const exact={versions:async()=>[active,existing],detail:async id=>String(id)===String(active.versionId)?proof:{moderInfo:marker(oldSha)}};
process.env.RUSTORE_REPLACE_DRAFT='1';
try{
 const replacement=await planRelease({api:exact,state:oldDraft,sha:latestSha});
 assert.equal(replacement.action,'build');assert.equal(replacement.versionCode,13);
 assert.equal(replacement.superseded.versionId,oldDraft.versionId);
 const missing=await planRelease({api:{...exact,versions:async()=>[active]},state:oldDraft,sha:latestSha});assert.equal(missing.action,'build');assert.equal(missing.versionCode,13);assert.equal(missing.priorAbsent,true);
 assert.equal((await planRelease({api:{...exact,versions:async()=>[active,existing,version(14,'MODERATION')]},state:oldDraft,sha:latestSha})).action,'wait');
 await assert.rejects(planRelease({api:{...exact,detail:async id=>String(id)===String(active.versionId)?proof:{moderInfo:'wrong draft'}},state:oldDraft,sha:latestSha}));
 const stage=await mkdtemp(tmpdir()+'/rustore-supersede-test-');
 try{
  const verifiedCandidate={...previous,versionCode:13,versionName:'1.4.13',apkSHA256:'d'.repeat(64)};
  const apk=stage+'/fixture.apk';await writeFile(apk,'synthetic verified candidate fixture');
  let removed=false,calls=[];
  const mock={...exact,versions:async()=>removed?[active]:[active,existing],request:async(path,options)=>{calls.push({path,options});if(options.method==='DELETE'){assert(path.endsWith('/2065052980'));removed=true;}if(path.endsWith('/version'))return 12345;return null}};
  const result=await submitRelease({api:mock,plan:replacement,previous,candidate:verifiedCandidate,apk,save:async()=>{}});
  assert.equal(result.phase,'submitted');assert.equal(calls[0].options.method,'DELETE');
  assert.deepEqual(calls[1].options.body.privacyDataTypes,['contacts','location']);
  assert.equal(calls[1].options.body.publishType,'INSTANTLY');
  let count=0;await assert.rejects(submitRelease({api:{...mock,versions:async()=>[active,existing,version(14,'DRAFT')],request:async()=>count++},plan:replacement,previous,candidate:verifiedCandidate,apk,save:async()=>{}}));assert.equal(count,0);
 }finally{await rm(stage,{recursive:true,force:true})}
}finally{delete process.env.RUSTORE_REPLACE_DRAFT}
console.log('PASS: exact obsolete owned draft replacement, active baseline, preservation of privacy declaration, and no mutations if another version exists');
