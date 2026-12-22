import assert from 'node:assert/strict';
import {verifyReleaseInputs,runtimeSha,backendSha,candidateSHA,certificateSHA} from '../scripts/rustore-publish-validated.mjs';
const testSha='9292311e1916f95140c0e26ff565674937535a00';
function fixture(){
 const previous={package:'ru.vputipoputka.poputi',versionCode:1,versionName:'1.3.0',debuggable:false,singleSigner:true,certificateSHA256:certificateSHA,apkSHA256:'c73c4bfa1708f8364fde86b77b128668f83cbfb209791e42faef518f9ffddbcc'};
 const candidate={...previous,versionCode:12,versionName:'1.4.12',apkSHA256:candidateSHA};
 const apkUid='2026/12/8/bb/7aca0f0f-5fe6-47cf-9d0c-c2c4490e22ba.zip';
 const plan={active:{versionId:2065012870,versionCode:1},versionCode:12,versionName:'1.4.12',nextVersionCode:12};
 const report={sourceSha:runtimeSha,testSourceSha:testSha,backendSha,apkSHA256:candidateSHA,android15:true,android11:true,upgrade:true,activeStoreCertificateVerified:true,activeStoreProof:{verified:true,method:'official-active-apkUid-container',versionId:2065012870,versionCode:1,apkUid,archiveBytes:9786002,apk:previous}};
 return {report,candidate,previous,plan,testSha,detail:{packages:[{apkUid,size:9786002}]}};
}
assert.equal(verifyReleaseInputs(fixture()),true);
for(const change of [
 f=>{f.report.activeStoreProof.verified=false},
 f=>{f.report.activeStoreCertificateVerified=false},
 f=>{f.report.activeStoreProof.method='owner-provided-original'},
 f=>{f.report.backendSha='a'.repeat(40)},
 f=>{f.testSha='b'.repeat(40)},
 f=>{f.candidate.apkSHA256='f'.repeat(64)},
 f=>{f.report.android11=false},
 f=>{f.report.upgrade=false},
 f=>{f.detail.packages[0].apkUid='different-active-container.zip'},
 f=>{f.detail.packages[0].size++},
 f=>{f.detail.packages.push({...f.detail.packages[0]})},
 f=>{f.report.activeStoreProof.versionId++},
 f=>{f.previous.certificateSHA256='d'.repeat(64)},
]){const f=fixture();change(f);assert.throws(()=>verifyReleaseInputs(f));}
console.log('PASS exact signed candidate, official active APK container, deployed-backend provenance and mandatory test guards; stale/owner-only/variant-changing releases rejected');
