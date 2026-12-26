import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {RuStoreApi,STORE_PACKAGE} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
import {planRelease,submitRelease,verifiedEvidence,compatible} from './rustore-release.mjs';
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
 const plan=await planRelease({api,state,sha:source});
 console.log('RETRY_PLAN '+JSON.stringify(plan));
 if(plan.action!=='build'||plan.priorAbsent!==true||plan.versionCode!==13||originalPlan.sourceSha!==source||originalPlan.versionCode!==13||String(plan.active.versionId)!==String(originalPlan.active.versionId))throw Error('Store state changed since exact-byte validation');
 compatible(previous,candidate,plan);
 const rawDetail=await api.detail(plan.active.versionId);
 const old=typesOf(rawDetail),expected=old;
 if(expected.length>50)throw Error('Existing privacy declarations require review');
 console.log('PRIVACY_DECLARATION_IDS '+JSON.stringify(expected));
 // The detail response groups types by category; creation accepts an array of IDs.
 const readDetail=api.detail.bind(api);
 api.detail=async id=>{const d=await readDetail(id);return {...d,privacyDataTypes:typesOf(d)}};
 const save=async next=>{await writeFile(dir+'/state.json',JSON.stringify({...next,runId:'51964820202',attempt:'1',validationRun:'51964820202',validationSha:'7984b16e48014b3239a3c80dfdef421e465296aa'},null,2)+'\n',{mode:0o600})};
 const request=api.request.bind(api);
 api.request=async(path,opt={})=>{
  console.log('STORE_OPERATION '+(opt.method||'GET')+' '+path);
  // Use provider's fully-qualified identifiers, not the illustrative 'location' in documentation.
  if(path===`/public/v1/application/${STORE_PACKAGE}/version`&&opt.method==='POST'){const {privacyDataTypes,...body}=opt.body;opt={...opt,body};}
  // No moderation submission until provider echoes all privacy IDs, including location.
  if(path.endsWith('/commit?priorityUpdate=0')){
    await backend();
    const id=path.split('/').at(-2),d=await readDetail(id);
    const actual=typesOf(d);console.log('ACTUAL_DECLARATION_IDS '+JSON.stringify(actual));console.log('DRAFT_PERMISSION_CATEGORIES '+JSON.stringify(Object.keys(d.permissions||{})));if(expected.some(x=>!actual.includes(x))||!actual.some(x=>/location/i.test(x))||!actual.some(x=>/email/i.test(x))||!String(d.privacyExplanation||'').includes('Фоновая геолокация не используется'))throw Error('Store did not retain all required disclosures; preserve uploaded draft for correction');
  }
  return request(path,opt);
 };
 await backend();
 const result=await submitRelease({api,plan,previous,candidate,apk:'out/po-puti-release.apk',save});
 console.log('RUSTORE_SUBMITTED '+JSON.stringify({versionId:result.versionId,versionCode:13,versionName:'1.4.13',status:result.status,apkSHA256:exact,publishType:'INSTANTLY'}));
 const observed=(await api.versions()).find(v=>String(v.versionId)===String(result.versionId));
 if(observed){result.status=observed.versionStatus;await save(result);console.log('RUSTORE_VERIFIED_STATUS '+JSON.stringify({versionId:result.versionId,status:result.status,publishType:observed.publishType}));}
}
try{await main()}catch(e){console.error('EXACT_RETRY_BLOCKED: '+e.message);process.exitCode=1}
