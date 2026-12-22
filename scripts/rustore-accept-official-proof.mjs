import {readFile,writeFile,copyFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {inspectApk} from './inspect-android-apk.mjs';
const file='out/rustore/active-store-proof.json';
const proof=JSON.parse(await readFile(file,'utf8'));
if(existsSync('out/rustore/official-active.apk')){
 const apk=await inspectApk('out/rustore/official-active.apk');
 if(apk.package!=='ru.vputipoputka.poputi'||apk.versionCode!==proof.versionCode||apk.debuggable||!apk.singleSigner||apk.certificateSHA256!=='cc1754a2125c477a391342a8a093c0f5e7efcacdca160947cdc91e012171138a')throw Error('Official active APK does not match the candidate identity and certificate; no upload permitted');
 Object.assign(proof,{verified:true,method:proof.method||'official-rustore-client',apk});
 await writeFile(file,JSON.stringify(proof,null,2)+'\n');
 await copyFile('out/rustore/official-active.apk','out/rustore/published.apk');
}
console.log('ACTIVE_STORE_PROOF_RESULT '+JSON.stringify(proof));
