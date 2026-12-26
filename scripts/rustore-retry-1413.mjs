import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {RuStoreApi,STORE_PACKAGE,releasePlan,downloadApk} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
import {planRelease,submitRelease,verifiedEvidence,compatible,marker} from './rustore-release.mjs';
const source='264a79d5ed8c581cdf4029782b5e09b2fcd3e891', exact='088a23113db12383b7faa5ba81f25cdbd06d43b731489bc6901067121b9b6f28', cert='cc1754a2125c477a391342a8a093c0f5e7efcacdca160947cdc91e012171138a';
const dir='out/rustore';
function typesOf(detail){
 const data=detail.privacyDataTypes;
 if(data==null)return [];
 let ids;
 if(Array.isArray(data))ids=data;
 else if(typeof data==='object')ids=Object.values(data).flatMap(group=>{
  if(!Array.isArray(group?.privacyDataList))throw Error('Unknown privacy declaration structure');
  return group.privacyDataList.map(item=>item.dataType);
 });
 else throw Error('Unsupported privacy declaration structure');
 if(ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_.-]{1,100}$/.test(id)))throw Error('Invalid privacy identifier');
 return [...new Set(ids)];
}
async function backend(){
 const r=await fetch('https://vputipoputka.ru/api/health',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const h=await r.json();if(!r.ok||h.ok!==true||h.release!==source)throw Error('Backend has changed; no store mutation');
}
const api=new RuStoreApi({origin:'https://public-api.rustore.ru',fetcher:async(url,opt)=>{
 const response=await fetch(url,opt);
 if(!response.ok){
  // Never emit response bodies or credentials. Report only known field names and error classes.
  let d={};try{d=await response.clone().json()}catch{}
  const m=String(d.message||'')+' '+JSON.stringify(d.errors||[]);
  const known=m.match(/privacyDataTypes|privacyExplanation|partialValue|publishType|moderInfo|packageSdkDto|inAppPurchaseTypes|location|contacts|versionCode|duplicate|invalid|validation|required|quota|limit|модерац[\p{L}]*|лимит[\p{L}]*|некоррект[\p{L}]*|недопустим[\p{L}]*|обязательн[\p{L}]*/giu)||[];
  console.log('PROVIDER_DIAGNOSTIC '+JSON.stringify({method:opt.method,path:new URL(url).pathname,status:response.status,fields:[...new Set(known)]}));
 }
 return response;
}});
async function main(){
 if(process.env.RUSTORE_SOURCE_SHA!==source||process.env.RUSTORE_REPLACE_DRAFT!=='1')throw Error('Wrong source');
 for(const args of [[source,'HEAD'],['origin/main','HEAD']])execFileSync('git',['diff','--exit-code',...args,'--','www','server','native','capacitor.config.json','package.json','package-lock.json','scripts/prepare-android.mjs','scripts/android-distribution.mjs'],{stdio:'pipe'});
 await backend();
 const previous=await inspectApk(dir+'/published.apk'),candidate=await inspectApk('out/po-puti-release.apk');
 if(candidate.apkSHA256!==exact||candidate.certificateSHA256!==cert||previous.apkSHA256!=='c73c4bfa1708f8364fde86b77b128668f83cbfb209791e42faef518f9ffddbcc')throw Error('Protected APK bytes differ');
 const report=JSON.parse(await readFile('out/android-release-tests.json','utf8'));
 verifiedEvidence(report,candidate,source);
 for(const name of ['android15','android11','upgrade']){
  const t=await readFile('out/'+name+'.txt','utf8');
  if(!/\bOK \(1 test\)/.test(t)||!/INSTRUMENTATION_CODE: -1/.test(t)||/FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed|shortMsg=/.test(t))throw Error('Signed instrumentation report did not pass: '+name);
 }
 const state=JSON.parse(await readFile(dir+'/state.json','utf8'));
 const originalPlan=JSON.parse(await readFile('out/verified-plan.json','utf8'));
 const versions=await api.versions(),own=versions.find(v=>String(v.versionId)==='2065067194');
 if(state?.schema!==1||state.package!==STORE_PACKAGE||state.sourceSha!==source||state.apkSHA256!==exact||state.certificateSHA256!==cert||state.tested!==true||state.versionCode!==13||String(state.versionId)!=='2065067194'||state.phase!=='uploaded'||own?.versionStatus!=='DRAFT')throw Error('Protected uploaded draft no longer matches exact candidate; inspect status without another upload');
 const others=versions.filter(v=>String(v.versionId)!=='2065067194');
 if(others.some(v=>['DRAFT','AUTO_CHECK','MODERATION','TAKEN_FOR_MODERATION','READY_FOR_PUBLICATION','PARTIAL_ACTIVE'].includes(v.versionStatus)))throw Error('Another pending release exists; preserve');
 const plan={...releasePlan(others),versionCode:13,versionName:'1.4.13',sourceSha:source,action:'build'};
 if(originalPlan.sourceSha!==source||originalPlan.versionCode!==13||String(plan.active.versionId)!=='2065012870'||plan.active.versionCode!==1||String(plan.active.versionId)!==String(originalPlan.active.versionId))throw Error('Active release changed');
 compatible(previous,candidate,plan);
 const active=await api.detail(plan.active.versionId),draft=await api.detail(state.versionId);
 if(!Array.isArray(active.packages)||active.packages.length!==1||active.packages[0].apkUid!=='2026/12/8/bb/7aca0f0f-5fe6-47cf-9d0c-c2c4490e22ba.zip'||Number(active.packages[0].size)!==9786002||!String(draft.moderInfo||'').startsWith(marker(source)))throw Error('Active proof or draft ownership changed');
 if(!Array.isArray(draft.packages)||draft.packages.length>1)throw Error('Unexpected package metadata; preserve');
 if(draft.packages.length===1){
  const p=draft.packages[0];
  if(typeof p.apkUid!=='string'||!/^\d{4}\/\d{1,2}\/\d{1,2}\/[a-f0-9]{2}\/[a-f0-9-]{36}\.zip$/.test(p.apkUid))throw Error('Unexpected uploaded APK container');
  await downloadApk('https://static.rustore.ru/'+p.apkUid,dir+'/owned.zip');
  execFileSync('python3',['-c',"import zipfile\nwith zipfile.ZipFile('out/rustore/owned.zip') as z:\n a=[i for i in z.infolist() if i.filename.endswith('.apk')]\n assert len(a)==1 and 0<a[0].file_size<300*1024*1024\n with z.open(a[0]) as source, open('out/rustore/owned.apk','wb') as target:\n  target.write(source.read(300*1024*1024))"],{stdio:'pipe',timeout:30000});
  if((await inspectApk(dir+'/owned.apk')).apkSHA256!==exact)throw Error('Owned uploaded APK bytes differ');
 }else console.log('OWNED_EXACT_UPLOAD_CONFIRMED_BY_CHECKPOINT');
 const expected=[...new Set([...typesOf(active),...typesOf(draft),'privacy.data.type.LOCATION.approximate','privacy.data.type.LOCATION.precise','privacy.data.type.PERSONAL_INFO.email_address'])];
 // IDs independently verified in RuStore's public catalog data for a listing disclosing these three types.
 if(expected.length>50)throw Error('Privacy declaration limit');
 const privacyExplanation=String(draft.privacyExplanation||'');
 if(!privacyExplanation.includes('Фоновая геолокация не используется'))throw Error('Required explanation absent; preserve');
 await backend();
 console.log('CORRECT_DRAFT_PRIVACY '+JSON.stringify(expected));
 await api.request(`/public/v2/application/${STORE_PACKAGE}/version/${state.versionId}`,{method:'PATCH',body:{privacyDataTypes:expected,privacyExplanation,publishType:'INSTANTLY',partialValue:100}});
 const after=await api.detail(state.versionId),actual=typesOf(after);
 console.log('VERIFIED_DRAFT_PRIVACY '+JSON.stringify(actual));
 if(expected.some(x=>!actual.includes(x))||!String(after.privacyExplanation||'').includes('Фоновая геолокация не используется'))throw Error('Provider did not retain all disclosure categories; preserve draft');
 const current=(await api.versions()).find(v=>String(v.versionId)===String(state.versionId));
 if(current?.versionStatus!=='DRAFT'||current.publishType!=='INSTANTLY')throw Error('Draft publication mode or status changed; preserve');
 await backend();
 const save=async()=>await writeFile(dir+'/state.json',JSON.stringify(state,null,2)+'\n',{mode:0o600});
 try{await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${state.versionId}/commit?priorityUpdate=0`,{method:'POST'})}
 catch(e){if(/HTTP 429\b/.test(e.message)){state.deferredReason='PROVIDER_MODERATION_LIMIT';state.lastQuotaCheck=new Date().toISOString();await save()}throw e}
 state.phase='submitted';state.status='AUTO_CHECK';delete state.deferredReason;await save();
 console.log('RUSTORE_SUBMITTED '+JSON.stringify({versionId:state.versionId,versionCode:13,versionName:'1.4.13',status:state.status,apkSHA256:exact,publishType:'INSTANTLY'}));
 const observed=(await api.versions()).find(v=>String(v.versionId)===String(state.versionId));
 if(observed){state.status=observed.versionStatus;await save();console.log('RUSTORE_VERIFIED_STATUS '+JSON.stringify({versionId:state.versionId,status:state.status,publishType:observed.publishType}));}
}
try{await main()}catch(e){console.error('EXACT_RETRY_BLOCKED: '+e.message);process.exitCode=1}
