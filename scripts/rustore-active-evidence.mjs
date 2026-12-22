// Read-only evidence from the active version's official metadata/download URLs.
import {writeFile,mkdir,unlink,readFile,appendFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {RuStoreApi,releasePlan,downloadApk,STORE_PACKAGE} from './rustore-api.mjs';
import {inspectApk} from './inspect-android-apk.mjs';
const expected='cc1754a2125c477a391342a8a093c0f5e7efcacdca160947cdc91e012171138a';
await mkdir('out/rustore',{recursive:true});
const api=new RuStoreApi(),plan=releasePlan(await api.versions());
const detail=await api.detail(plan.active.versionId);
const proof={versionId:plan.active.versionId,versionCode:plan.active.versionCode,versionName:plan.active.versionName,verified:false,method:null};
const packages=Array.isArray(detail.packages)?detail.packages:[];
console.log('ACTIVE_PACKAGE_METADATA_FIELDS '+JSON.stringify(packages.map(p=>({keys:Object.keys(p),fileName:p.fileName,size:p.size,versionName:p.versionName,versionCode:p.versionCode,verCode:p.verCode,apkUid:p.apkUid}))));
// apkUid is an official object key, NOT the size/path of an unwrapped APK.
// RuStore stores an APK plus optional baseline profiles in this ZIP container.
if(packages.length===1){
 const p=packages[0];
 if(typeof p.apkUid==='string'&&/^\d{4}\/\d{1,2}\/\d{1,2}\/[a-f0-9]{2}\/[a-f0-9-]{36}\.zip$/.test(p.apkUid)){
  await downloadApk('https://static.rustore.ru/'+p.apkUid,'out/rustore/official-active-package.zip');
  const archive=await readFile('out/rustore/official-active-package.zip');
  if(archive.length!==Number(p.size))throw Error('Official APK container size differs from active API metadata');
  execFileSync('python3',['-c',[
   'import zipfile',
   "with zipfile.ZipFile('out/rustore/official-active-package.zip') as z:",
   " a=[i for i in z.infolist() if i.filename.endswith('.apk')]",
   " assert len(a)==1 and 0<a[0].file_size<=300*1024*1024, 'Invalid active APK archive'",
   " with z.open(a[0]) as source, open('out/rustore/official-active.apk','wb') as target:",
   '  total=0',
   '  while True:',
   '   chunk=source.read(1024*1024)',
   '   if not chunk:break',
   '   total+=len(chunk)',
   '   assert total<=300*1024*1024',
   '   target.write(chunk)',
   '  assert total==a[0].file_size',
  ].join('\n')],{timeout:30000,stdio:'pipe'});
  const apk=await inspectApk('out/rustore/official-active.apk');
  if(apk.package!==STORE_PACKAGE||apk.versionCode!==plan.active.versionCode||apk.versionName!==plan.active.versionName||apk.debuggable||!apk.singleSigner||apk.certificateSHA256!==expected)throw Error('Official active APK certificate/identity mismatch; no upload permitted');
  Object.assign(proof,{verified:true,method:'official-active-apkUid-container',apkUid:p.apkUid,archiveBytes:archive.length,archiveSHA256:createHash('sha256').update(archive).digest('hex'),apk});
 }
}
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
for(const url of (proof.verified?[]:[...new Set(urls)].slice(0,5))){
 try{
  await downloadApk(url,'out/rustore/official-active.apk');
  const apk=await inspectApk('out/rustore/official-active.apk');
  if(apk.package!==STORE_PACKAGE||apk.versionCode!==plan.active.versionCode||apk.debuggable||!apk.singleSigner)throw Error('Official APK identity differs from active metadata');
  if(apk.certificateSHA256!==expected)throw Error('ACTIVE_CERTIFICATE_MISMATCH');
  Object.assign(proof,{verified:true,method:'official-active-version-download',apk});break;
 }catch(error){if(error.message==='ACTIVE_CERTIFICATE_MISMATCH')throw error;await unlink('out/rustore/official-active.apk').catch(()=>{});console.log('Official active download unavailable; no signature claim made')}
}
await writeFile('out/rustore/active-store-proof.json',JSON.stringify(proof,null,2)+'\n');
if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'verified='+proof.verified+'\n');
console.log('ACTIVE_STORE_CERTIFICATE_EVIDENCE '+JSON.stringify(proof));
