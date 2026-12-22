// Read-only evidence from the active version's official metadata/download URLs.
import {writeFile,mkdir,unlink} from 'node:fs/promises';
import {RuStoreApi,releasePlan,downloadApk,STORE_PACKAGE} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
const expected='cc1754a2125c477a391342a8a093c0f5e7efcacdca160947cdc91e012171138a';
await mkdir('out/rustore',{recursive:true});
const api=new RuStoreApi(),plan=releasePlan(await api.versions());
const detail=await api.detail(plan.active.versionId);
const proof={versionId:plan.active.versionId,versionCode:plan.active.versionCode,versionName:plan.active.versionName,verified:false,method:null};
const packages=Array.isArray(detail.packages)?detail.packages:[];
console.log('ACTIVE_PACKAGE_METADATA_FIELDS '+JSON.stringify(packages.map(p=>({keys:Object.keys(p),fileName:p.fileName,size:p.size,versionName:p.versionName,versionCode:p.versionCode,verCode:p.verCode,apkUid:p.apkUid}))));
const urls=[];
function visit(value,path=[]){
 if(!value||typeof value!=='object')return;
 for(const [key,v] of Object.entries(value)){
  if(typeof v==='string'&&/^(?:apkUrl|downloadUrl|fileUrl|downloadLink)$/i.test(key)&&/^https:\/\//.test(v)){
   const u=new URL(v);if(/(^|\.)rustore\.ru$/.test(u.hostname)&&(/\.apk(?:[?#]|$)/i.test(v)||/apk/i.test(path.join('.'))))urls.push(v);
  }
  if(v&&typeof v==='object')visit(v,[...path,key]);
 }
}
visit(detail);
for(const url of [...new Set(urls)].slice(0,5)){
 try{
  await downloadApk(url,'out/rustore/official-active.apk');
  const apk=await inspectApk('out/rustore/official-active.apk');
  if(apk.package!==STORE_PACKAGE||apk.versionCode!==plan.active.versionCode||apk.debuggable||!apk.singleSigner)throw Error('Official APK identity differs from active metadata');
  if(apk.certificateSHA256!==expected)throw Error('ACTIVE_CERTIFICATE_MISMATCH');
  Object.assign(proof,{verified:true,method:'official-active-version-download',apk});break;
 }catch(error){if(error.message==='ACTIVE_CERTIFICATE_MISMATCH')throw error;await unlink('out/rustore/official-active.apk').catch(()=>{});console.log('Official active download unavailable; no signature claim made')}
}
await writeFile('out/rustore/active-store-proof.json',JSON.stringify(proof,null,2)+'\n');
console.log('ACTIVE_STORE_CERTIFICATE_EVIDENCE '+JSON.stringify(proof));
