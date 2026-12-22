// Explicit Android-only release: immutable APK + signed tests against the exact
// deployed backend. Continuous main/web deployment guards remain unchanged.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {RuStoreApi,releasePlan,downloadApk,STORE_PACKAGE} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
import {planRelease,submitRelease,verifiedEvidence,compatible,marker} from './rustore-release.mjs';
export const runtimeSha='e3bdbd415961e87fba115d5b2904615195d62398';
export const backendSha='4e499bd73cad1c82f1aeafd3d2f0f4a0c1f548af';
export const candidateSHA='183678d28f10fc8b18ed1d9d84a80451049cc03ff752ddf6e06dddf233ef8b6e';
export const certificateSHA='cc1754a2125c477a391342a8a093c0f5e7efcacdca160947cdc91e012171138a';
const directory='out/rustore';
export function verifyReleaseInputs({report,candidate,previous,plan,testSha,detail}){
 verifiedEvidence(report,candidate,runtimeSha);compatible(previous,candidate,plan);
 if(report.testSourceSha!==testSha||report.backendSha!==backendSha||candidate.apkSHA256!==candidateSHA||candidate.certificateSHA256!==certificateSHA)throw Error('Exact candidate/backend/test provenance mismatch');
 const proof=report.activeStoreProof;
 if(report.activeStoreCertificateVerified!==true||proof?.verified!==true||proof.method!=='official-active-apkUid-container'||String(proof.versionId)!==String(plan.active.versionId)||proof.versionCode!==previous.versionCode||proof.apk?.apkSHA256!==previous.apkSHA256||proof.apk?.certificateSHA256!==candidate.certificateSHA256)throw Error('Official active-store APK certificate evidence is missing or stale');
 if(!Array.isArray(detail.packages)||detail.packages.length!==1||detail.packages[0].apkUid!==proof.apkUid||Number(detail.packages[0].size)!==proof.archiveBytes)throw Error('Active APK container changed since signed upgrade tests');
 for(const name of ['android15','android11','upgrade'])if(report[name]!==true)throw Error('Required signed check absent');
 return true;
}
async function healthyExpectedBackend(){
 const r=await fetch('https://vputipoputka.ru/api/health',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const h=await r.json();if(!r.ok||h.ok!==true||h.release!==backendSha)throw Error('Deployed backend changed after compatibility tests; no store mutation permitted');
}
async function main(){
 await mkdir(directory,{recursive:true});
 if(process.env.RUSTORE_SOURCE_SHA!==runtimeSha||!/^[a-f0-9]{40}$/.test(process.env.VALIDATED_TEST_SHA||''))throw Error('Unexpected validated release source');
 execFileSync('git',['diff','--exit-code',runtimeSha,'HEAD','--','www','native','capacitor.config.json','package.json','package-lock.json','scripts/prepare-android.mjs','scripts/android-distribution.mjs'],{stdio:'pipe'});
 execFileSync('git',['diff','--exit-code','origin/main','HEAD','--','www','native','capacitor.config.json','package.json','package-lock.json','scripts/prepare-android.mjs','scripts/android-distribution.mjs'],{stdio:'pipe'});
 const api=new RuStoreApi({minimumGapMs:1500});
 let state=null;try{state=JSON.parse(await readFile(directory+'/state.json','utf8'))}catch(error){if(error.code!=='ENOENT')throw error}
 console.log('RUSTORE_RELEASE_CHECKPOINT '+JSON.stringify(state?{versionId:state.versionId,versionCode:state.versionCode,status:state.status,phase:state.phase}:null));
 const observedVersions=state?await api.versions():null;
 const own=observedVersions?.find(v=>String(v.versionId)===String(state.versionId));
 const resuming=own?.versionStatus==='DRAFT'&&['created','uploaded'].includes(state?.phase);
 let ownDetail;
 let plan;
 if(resuming){
  if(state.schema!==1||state.package!==STORE_PACKAGE||state.sourceSha!==runtimeSha||state.apkSHA256!==candidateSHA||state.certificateSHA256!==certificateSHA||state.tested!==true||state.versionCode!==12||!/^\d+$/.test(String(state.versionId)))throw Error('Owned draft checkpoint does not match the verified candidate');
  ownDetail=await api.detail(state.versionId);
  if(!String(ownDetail.moderInfo||'').startsWith(marker(runtimeSha)))throw Error('Draft ownership marker differs; no modification permitted');
  const others=observedVersions.filter(v=>String(v.versionId)!==String(state.versionId));
  if(others.some(v=>['DRAFT','AUTO_CHECK','MODERATION','TAKEN_FOR_MODERATION','READY_FOR_PUBLICATION','PARTIAL_ACTIVE'].includes(v.versionStatus)))throw Error('Another pending release exists; preserved');
  plan={...releasePlan(others),action:'build',sourceSha:runtimeSha,versionCode:state.versionCode,versionName:state.versionName};
 }else plan=await planRelease({api,state,sha:runtimeSha});
 if(plan.action!=='build'){
  console.log('RUSTORE_EXISTING_RELEASE '+JSON.stringify(plan));
  if(state&&plan.versionId){state.status=plan.status;await writeFile(directory+'/state.json',JSON.stringify(state,null,2)+'\n',{mode:0o600})}
  return;
 }
 const previous=await inspectApk(directory+'/published.apk'),candidate=await inspectApk('out/po-puti-release.apk');
 const report=JSON.parse(await readFile('out/android-release-tests.json','utf8'));
 verifyReleaseInputs({report,candidate,previous,plan,testSha:process.env.VALIDATED_TEST_SHA,detail:await api.detail(plan.active.versionId)});
 for(const name of ['android15','android11','upgrade']){
  const text=await readFile('out/'+name+'.txt','utf8');
  if(!/\bOK \(1 test\)/.test(text)||!/INSTRUMENTATION_CODE: -1/.test(text)||/FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed|shortMsg=/.test(text))throw Error('Protected signed instrumentation report is unsuccessful: '+name);
 }
 await healthyExpectedBackend();
 await writeFile(directory+'/plan.json',JSON.stringify(plan,null,2)+'\n');
 const save=async next=>{await writeFile(directory+'/state.json',JSON.stringify({...next,backendSha,validationRun:process.env.VALIDATION_RUN,validationSha:process.env.VALIDATED_TEST_SHA},null,2)+'\n',{mode:0o600})};
 if(resuming){
  if(!Array.isArray(ownDetail.packages))throw Error('Owned draft package metadata is unavailable');
  if(ownDetail.packages.length===0){
   if(state.phase==='created'){
    const form=new FormData();form.set('file',new File([await readFile('out/po-puti-release.apk')],'po-puti-release.apk',{type:'application/vnd.android.package-archive'}));
    await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${state.versionId}/apk?isMainApk=true&servicesType=Unknown`,{method:'POST',body:form});
   }else{
    // The documented API upload stays hidden in Console until commit. The
    // protected 'uploaded' checkpoint was saved only after upload returned OK.
    // All exact-byte signature/upgrade/active-store checks above still apply.
    console.log('OWNED_UPLOAD_ALREADY_CONFIRMED: defer package visibility until commit; do not upload again');
   }
  }else{
   if(ownDetail.packages.length!==1)throw Error('Unexpected draft variants; preserved');
   const p=ownDetail.packages[0];
   if(typeof p.apkUid!=='string'||!/^\d{4}\/\d{1,2}\/\d{1,2}\/[a-f0-9]{2}\/[a-f0-9-]{36}\.zip$/.test(p.apkUid))throw Error('Owned uploaded APK container unavailable');
   await downloadApk('https://static.rustore.ru/'+p.apkUid,directory+'/owned-upload.zip');
   execFileSync('python3',['-c',"import zipfile\nwith zipfile.ZipFile('out/rustore/owned-upload.zip') as z:\n a=[i for i in z.infolist() if i.filename.endswith('.apk')]\n assert len(a)==1 and 0<a[0].file_size<300*1024*1024\n with z.open(a[0]) as source, open('out/rustore/owned-upload.apk','wb') as target:\n  target.write(source.read(300*1024*1024))"],{timeout:30000,stdio:'pipe'});
   if((await inspectApk(directory+'/owned-upload.apk')).apkSHA256!==candidateSHA)throw Error('Owned draft APK bytes changed; preserved');
  }
  state.phase='uploaded';await save(state);
  await healthyExpectedBackend();
  await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${state.versionId}/commit?priorityUpdate=0`,{method:'POST'});
  state.phase='submitted';state.status='AUTO_CHECK';await save(state);
 }else state=await submitRelease({api,plan,previous,candidate,apk:'out/po-puti-release.apk',save});
 let observed;
 for(let i=0;i<6;i++){
  const versions=await api.versions();observed=versions.find(v=>String(v.versionId)===String(state.versionId));
  if(observed&&observed.versionStatus!=='DRAFT')break;
  if(i<5)await new Promise(r=>setTimeout(r,5000));
 }
 if(observed){state.status=String(observed.versionStatus);await save(state)}
 console.log('RUSTORE_RELEASE_RESULT '+JSON.stringify({versionId:state.versionId,versionCode:state.versionCode,versionName:state.versionName,phase:state.phase,status:observed?.versionStatus||'NOT_YET_VISIBLE',publishType:observed?.publishType||'INSTANTLY',apkSHA256:candidate.apkSHA256}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main()}catch(error){console.error('RUSTORE_VALIDATED_RELEASE_BLOCKED: '+error.message);process.exitCode=1}
