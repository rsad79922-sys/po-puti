// Read-only account moderation status. Never cancels/changes another application.
import {readFile,writeFile} from 'node:fs/promises';
import {RuStoreApi,STORE_PACKAGE} from './rustore-api.mjs';
const path='out/rustore/state.json';
const state=JSON.parse(await readFile(path,'utf8'));
if(!state||String(state.versionId)!=='2065052980'||state.phase!=='uploaded'){
 console.log('RUSTORE_QUOTA_PREFLIGHT: no deferred owned upload to inspect');
}else{
 const api=new RuStoreApi({minimumGapMs:1500});
 let pendingCount=null,knownLegacyPending=false;
 try{
  const apps=await api.request('/public/v1/application?pagination=true&pageSize=100');
  if(!Array.isArray(apps.content))throw Error('Application visibility unavailable');
  if(apps.content.length>=100)throw Error('Full moderation visibility requires pagination');
  pendingCount=0;
  for(const app of apps.content){
   const packageName=app.packageName;
   if(packageName===STORE_PACKAGE||!/^\w[\w.]+$/.test(packageName||''))continue;
   const versions=await api.request(`/public/v1/application/${packageName}/version?page=0&size=100`);
   if(!Array.isArray(versions.content))throw Error('Other version status unavailable');
   const pending=versions.content.some(v=>['AUTO_CHECK','MODERATION','TAKEN_FOR_MODERATION'].includes(v.versionStatus));
   if(pending){pendingCount++;if(packageName==='ru.poputi.app')knownLegacyPending=true}
  }
 }catch{pendingCount=null}
 const observedThreshold=Number.isInteger(state.quotaPendingApplicationCount)&&state.quotaPendingApplicationCount>0?state.quotaPendingApplicationCount:pendingCount;
 state.deferredReason='ACCOUNT_MODERATION_QUOTA';state.lastQuotaCheck=new Date().toISOString();
 if(Number.isInteger(observedThreshold))state.quotaPendingApplicationCount=observedThreshold;
 await writeFile(path,JSON.stringify(state,null,2)+'\n',{mode:0o600});
 console.log('RUSTORE_ACCOUNT_QUOTA_CHECK '+JSON.stringify({versionId:state.versionId,status:state.status,phase:state.phase,pendingOtherApplications:pendingCount,threshold:observedThreshold,knownLegacyPending,checkedAt:state.lastQuotaCheck}));
 if(pendingCount!==null&&observedThreshold>0&&pendingCount>=observedThreshold){
  console.log('RUSTORE_WAITING_ACCOUNT_MODERATION: preserve this exact draft and wait for an existing moderation to complete');
  process.exitCode=75;
 }
}
