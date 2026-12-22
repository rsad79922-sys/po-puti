// Read-only signing provenance audit. Never creates/exports a private key.
import {lstat,readdir,readFile} from 'node:fs/promises';
import {X509Certificate,createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {execFileSync} from 'node:child_process';
const base='/etc/po-puti/rustore-signing/ru.vputipoputka.poputi';
const status={vault:base,keyPresent:false,passwordPresent:false,certificateSHA256:null,keyCertificateVerified:false};
for(const [field,name] of [['keyPresent','po-puti-release.p12'],['passwordPresent','store-password']])try{const s=await lstat(base+'/'+name);status[field]=s.isFile()&&!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o077)===0}catch{}
try{status.certificateSHA256=new X509Certificate(await readFile(base+'/certificate.pem')).fingerprint256.replaceAll(':','').toLowerCase()}catch{}
if(status.keyPresent&&status.passwordPresent)try{
 const der=execFileSync('keytool',['-exportcert','-keystore',base+'/po-puti-release.p12','-storetype','PKCS12','-alias','po-puti-direct-release','-storepass:file',base+'/store-password'],{stdio:['ignore','pipe','pipe'],timeout:15000});
 const cert=new X509Certificate(der);status.keyCertificateVerified=cert.fingerprint256.replaceAll(':','').toLowerCase()===status.certificateSHA256;
}catch{}
console.log('EXISTING_RUSTORE_SIGNING '+JSON.stringify(status));
const roots=['/var/lib/po-puti-downloads','/var/backups/po-puti-android-publish','/var/lib/po-puti/downloads','/var/lib/po-puti-android-builds','/var/lib/po-puti-rustore-builds','/etc/po-puti/rustore-signing','/var/backups/po-puti-rustore-signing','/root','/tmp'];
let visited=0;
async function walk(directory,depth){
 if(++visited>2000||depth>3)return;
 let entries;try{entries=await readdir(directory,{withFileTypes:true})}catch{return}
 for(const entry of entries){
  if(entry.isSymbolicLink())continue;const path=directory+'/'+entry.name;
  if(entry.isDirectory()&&directory!=='/root'&&(directory!=='/tmp'||/^po-puti|^poputi|^rustore/.test(entry.name))){await walk(path,depth+1);continue}
  if(!entry.isFile())continue;
  if(entry.name==='release-info.json')try{
   const s=await lstat(path);if(s.size>16384)continue;const d=JSON.parse(await readFile(path,'utf8'));
   console.log('EXISTING_APK_METADATA '+JSON.stringify({path,package:d.package,versionCode:d.versionCode,versionName:d.versionName,certificateSHA256:d.certificateSHA256,apkSHA256:d.apkSHA256,bytes:d.bytes}));
  }catch{}
  if(entry.name.endsWith('.apk')&&(!['/root','/tmp'].includes(directory)||/po[-_]?puti|poputi|vputi/i.test(entry.name))){
   const s=await lstat(path);if(s.size>300*1024*1024)continue;const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);
   console.log('EXISTING_APK_FILE '+JSON.stringify({path,bytes:s.size,apkSHA256:hash.digest('hex')}));
  }
 }
}
for(const root of roots)await walk(root,0);
