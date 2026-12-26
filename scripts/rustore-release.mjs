import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {RuStoreApi,STORE_PACKAGE,releasePlan} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
const pending=new Set(['DRAFT','AUTO_CHECK','MODERATION','TAKEN_FOR_MODERATION','READY_FOR_PUBLICATION','PARTIAL_ACTIVE']);
export const marker=sha=>'PoPuti CI '+sha;
export function decide(plan,state,sha){
 if(!/^[a-f0-9]{40}$/.test(sha||''))throw Error('Release source must be a full Git commit');
 if(state){
  if(state.schema!==1||state.package!==STORE_PACKAGE||!Number.isSafeInteger(state.versionCode)||!/^[a-f0-9]{40}$/.test(state.sourceSha||''))throw Error('Invalid durable RuStore release state; preserved for review');
  const own=plan.versions.find(v=>String(v.versionId)===String(state.versionId));
  if(!own)throw Error('Tracked release is missing from RuStore; refusing another draft');
  if(own.versionCode!==state.versionCode)throw Error('Tracked release version changed');
  if(pending.has(own.status))return {action:'wait',status:own.status,versionId:own.versionId};
  if(['ACTIVE','PREVIOUS_ACTIVE','ARCHIVED'].includes(own.status)&&state.sourceSha===sha)return {action:'current',status:own.status,versionId:own.versionId};
  if(['REJECTED_BY_MODERATOR','AUTO_CHECK_FAILED'].includes(own.status)&&state.sourceSha===sha)throw Error('This commit was rejected by RuStore; fix the reported issue before another release');
 }
 if(plan.versions.some(v=>pending.has(v.status)))return {action:'wait',status:'EXISTING_CONSOLE_VERSION'};
 return {action:'build',versionCode:plan.nextVersionCode,versionName:'1.4.'+plan.nextVersionCode,sourceSha:sha};
}
export function compatible(previous,candidate,plan){
 if(previous.package!==STORE_PACKAGE||candidate.package!==STORE_PACKAGE||previous.debuggable||candidate.debuggable||!previous.singleSigner||!candidate.singleSigner||candidate.certificateSHA256!==previous.certificateSHA256)throw Error('Published package/signature compatibility failed; no upload permitted');
 if(previous.versionCode!==plan.active.versionCode||candidate.versionCode!==plan.versionCode||candidate.versionCode<plan.nextVersionCode||candidate.versionName!==plan.versionName)throw Error('Release version does not match the live RuStore plan');
 return true;
}
export function verifiedEvidence(report,candidate,sha){
 if(!/^[a-f0-9]{40}$/.test(sha||'')||report?.sourceSha!==sha||report.apkSHA256!==candidate.apkSHA256||report.android15!==true||report.android11!==true||report.upgrade!==true)throw Error('Signed APK lacks successful emulator/upgrade checks for these exact bytes and source');
 return true;
}
export async function planRelease({api=new RuStoreApi(),state=null,sha=process.env.RUSTORE_SOURCE_SHA||process.env.GITHUB_SHA}={}){
 const plan=releasePlan(await api.versions());
 if(process.env.RUSTORE_REPLACE_DRAFT==='1'){
  const detail=await api.detail(plan.active.versionId);
  if(String(plan.active.versionId)!=='2065012870'||plan.active.versionCode!==1||!Array.isArray(detail.packages)||detail.packages.length!==1||detail.packages[0].apkUid!=='2026/12/8/bb/7aca0f0f-5fe6-47cf-9d0c-c2c4490e22ba.zip'||Number(detail.packages[0].size)!==9786002)throw Error('Published APK container differs from previously verified active-store proof');
 }
 const missingObsolete=process.env.RUSTORE_REPLACE_DRAFT==='1'&&state?.schema===1&&state.package===STORE_PACKAGE&&state.sourceSha==='e3bdbd415961e87fba115d5b2904615195d62398'&&sha==='264a79d5ed8c581cdf4029782b5e09b2fcd3e891'&&String(state.versionId)==='2065052980'&&state.versionCode===12&&state.phase==='uploaded'&&state.tested===true&&!plan.versions.some(v=>String(v.versionId)===String(state.versionId));
 if(missingObsolete){
  console.log('OLD_DRAFT_NO_LONGER_LISTED '+JSON.stringify(plan.versions));
  if(plan.versions.some(v=>pending.has(v.status)))return {...plan,action:'wait',status:'EXISTING_CONSOLE_VERSION'};
  const versionCode=Math.max(plan.nextVersionCode,13);
  return {...plan,action:'build',sourceSha:sha,versionCode,versionName:'1.4.'+versionCode,nextVersionCode:versionCode,priorAbsent:true};
 }
 const decision=decide(plan,state,sha);
 if(state){
  const detail=await api.detail(state.versionId);
  if(!String(detail.moderInfo||'').startsWith(marker(state.sourceSha)))throw Error('Tracked version is not owned by this release automation');
 }
 // Explicit single-use replacement of the known obsolete, unsubmitted owned draft.
 if(process.env.RUSTORE_REPLACE_DRAFT==='1'&&state?.sourceSha==='e3bdbd415961e87fba115d5b2904615195d62398'&&sha==='264a79d5ed8c581cdf4029782b5e09b2fcd3e891'&&String(state.versionId)==='2065052980'&&state.versionCode===12&&state.tested===true&&state.phase==='uploaded'&&decision.status==='DRAFT'&&plan.active.versionCode===1&&String(plan.active.versionId)==='2065012870'&&!plan.versions.some(v=>pending.has(v.status)&&String(v.versionId)!==String(state.versionId))){
  return {...plan,action:'build',sourceSha:sha,versionCode:plan.nextVersionCode,versionName:'1.4.'+plan.nextVersionCode,superseded:{versionId:state.versionId,versionCode:state.versionCode,sourceSha:state.sourceSha,apkSHA256:state.apkSHA256}};
 }
 return {...plan,...decision};
}
export async function submitRelease({api=new RuStoreApi(),plan,previous,candidate,apk,save}={}){
 if(plan.action!=='build')throw Error('There is no approved build plan');
 compatible(previous,candidate,plan);
 let fresh=releasePlan(await api.versions());
 if(plan.superseded){
  const old=plan.superseded;
  if(process.env.RUSTORE_REPLACE_DRAFT!=='1'||String(old.versionId)!=='2065052980'||old.versionCode!==12||old.sourceSha!=='e3bdbd415961e87fba115d5b2904615195d62398'||plan.sourceSha!=='264a79d5ed8c581cdf4029782b5e09b2fcd3e891'||String(fresh.active.versionId)!==String(plan.active.versionId)||fresh.nextVersionCode!==plan.versionCode||!fresh.versions.some(v=>String(v.versionId)===String(old.versionId)&&v.status==='DRAFT'&&v.versionCode===old.versionCode)||fresh.versions.some(v=>pending.has(v.status)&&String(v.versionId)!==String(old.versionId)))throw Error('Old draft or active release changed; refusing replacement');
  if(!String((await api.detail(old.versionId)).moderInfo||'').startsWith(marker(old.sourceSha)))throw Error('Old draft ownership marker mismatch');
  // Candidate has already passed exact-byte signed upgrade tests. The old draft
  // is unpublished and its signed APK and checkpoint are preserved on the VPS.
  await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${old.versionId}`,{method:'DELETE'});
  fresh=releasePlan(await api.versions());
  if(fresh.nextVersionCode>plan.versionCode||String(fresh.active.versionId)!==String(plan.active.versionId)||fresh.versions.some(v=>pending.has(v.status)))throw Error('Store changed after removing obsolete unpublished draft; no new upload');
 }else if((plan.priorAbsent?Math.max(fresh.nextVersionCode,13)!==plan.versionCode:fresh.nextVersionCode!==plan.versionCode)||fresh.active.versionId!==plan.active.versionId||fresh.versions.some(v=>pending.has(v.status)))throw Error('RuStore changed while tests were running; refusing stale release');
 const payload={publishType:'INSTANTLY',partialValue:100,whatsNew:'Обновлены регистрация по почте, восстановление пароля, расчёт маршрутов по городам, ссылки поездок, приглашения друзей, геолокация и интерфейс бонусов. Бонусная акция активируется отдельно.',moderInfo:marker(plan.sourceSha)+' Проверены email, вход, поиск и обновление с сохранением данных.'};
 if(process.env.RUSTORE_REPLACE_DRAFT==='1'){
  const detail=await api.detail(fresh.active.versionId);
  const old=Array.isArray(detail.privacyDataTypes)?detail.privacyDataTypes:[];
  if(old.some(v=>typeof v!=='string'))throw Error('Existing privacy declarations require manual review');
  payload.privacyDataTypes=[...new Set([...old,'location'])];
  payload.privacyExplanation=[String(detail.privacyExplanation||'').trim(),'Геолокация запрашивается только с разрешения пользователя для определения города и поиска ближайших поездок. Отказ не блокирует регистрацию и поиск. Фоновая геолокация не используется.'].filter(Boolean).join(' ');
  if(payload.privacyExplanation.length>4000)throw Error('Privacy declaration too long');
 }
 // Omitted listing/privacy/contact fields inherit the current published version.
 const id=await api.request(`/public/v1/application/${STORE_PACKAGE}/version`,{method:'POST',body:payload});
 if(!/^\d+$/.test(String(id)))throw Error('Created draft has no valid identifier; inspect Console before retrying');
 const state={schema:1,package:STORE_PACKAGE,sourceSha:plan.sourceSha,versionId:id,versionCode:candidate.versionCode,versionName:candidate.versionName,certificateSHA256:candidate.certificateSHA256,apkSHA256:candidate.apkSHA256,runId:process.env.GITHUB_RUN_ID||'',attempt:process.env.GITHUB_RUN_ATTEMPT||'',status:'DRAFT',phase:'created',tested:true};
 await save(state);
 const form=new FormData();form.set('file',new File([await readFile(apk)],'po-puti-release.apk',{type:'application/vnd.android.package-archive'}));
 await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${id}/apk?isMainApk=true&servicesType=Unknown`,{method:'POST',body:form});
 state.phase='uploaded';await save(state);
 try{
  await api.request(`/public/v1/application/${STORE_PACKAGE}/version/${id}/commit?priorityUpdate=0`,{method:'POST'});
 }catch(error){
  if(/HTTP 429\b/.test(error.message)){state.deferredReason='PROVIDER_MODERATION_LIMIT';state.lastQuotaCheck=new Date().toISOString();await save(state);}
  throw error;
 }
 state.phase='submitted';state.status='AUTO_CHECK';await save(state);return state;
}
const directory='out/rustore',statePath=resolve(directory,'state.json');
async function localState(){try{return JSON.parse(await readFile(statePath,'utf8'))}catch(error){if(error.code==='ENOENT')return null;throw Error('Invalid local release state')}}
async function save(state){await writeFile(statePath,JSON.stringify(state,null,2)+'\n',{mode:0o600})}
async function main(){
 await mkdir(directory,{recursive:true});const command=process.argv[2];
 if(command==='plan'){
  const state=await localState(),plan=await planRelease({state});
  if(state&&plan.versionId){state.status=plan.status;await save(state)}
  await writeFile(resolve(directory,'plan.json'),JSON.stringify(plan,null,2)+'\n');
  console.log('RUSTORE_RELEASE_PLAN '+JSON.stringify(plan));
  if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,`action=${plan.action}\nversion_code=${plan.versionCode||''}\nversion_name=${plan.versionName||''}\nsource_sha=${process.env.RUSTORE_SOURCE_SHA||process.env.GITHUB_SHA}\n`,{flag:'a'});
 }else if(command==='submit'){
  const plan=JSON.parse(await readFile(resolve(directory,'plan.json'),'utf8'));
  if(plan.sourceSha!==(process.env.RUSTORE_SOURCE_SHA||process.env.GITHUB_SHA))throw Error('Build source no longer matches release plan');
  const previous=await inspectApk(resolve(directory,'published.apk')),candidate=await inspectApk('out/po-puti-release.apk');
  const report=JSON.parse(await readFile('out/android-release-tests.json','utf8'));
  verifiedEvidence(report,candidate,plan.sourceSha);
  const state=await submitRelease({plan,previous,candidate,apk:'out/po-puti-release.apk',save});
  console.log('RUSTORE_SUBMITTED '+JSON.stringify(state));
 }else throw Error('Usage: rustore-release.mjs plan|submit');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main()}catch(error){console.error('RUSTORE_RELEASE_BLOCKED: '+error.message);process.exitCode=1}
