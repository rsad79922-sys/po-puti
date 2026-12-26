// Runs as root on the pinned VPS. Never creates, rotates, copies or exports a private key.
import {readFile,lstat,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {pathToFileURL} from 'node:url';
function run(bin,args){try{return execFileSync(bin,args,{encoding:'buffer',timeout:120000,stdio:['ignore','pipe','pipe']})}catch{throw Error('Protected Android signing operation failed; diagnostics suppressed')}}
async function privateFile(path){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o077)!==0)throw Error('Signing input has unsafe ownership or permissions')}
export async function signStore(stage,fingerprint,{candidateOnly=false,testOnly=false}={}){
 if(typeof candidateOnly!=='boolean'||typeof testOnly!=='boolean'||(candidateOnly&&testOnly))throw Error('Invalid signing scope');
 if(!/^\/var\/lib\/po-puti-rustore-builds\/run-\d+-\d+$/.test(stage)||!/^[a-f0-9]{64}$/.test(fingerprint))throw Error('Invalid store signing stage or expected public certificate');
 const directory=await lstat(stage);if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==0||(directory.mode&0o077)!==0)throw Error('Unsafe store signing directory');
 const dedicated='/etc/po-puti/rustore-signing',original=dedicated+'/ru.vputipoputka.poputi',direct='/etc/po-puti/android-signing';
 const vault=existsSync(original+'/po-puti-release.p12')?original:existsSync(dedicated+'/po-puti-release.p12')?dedicated:direct;
 const key=vault+'/po-puti-release.p12',password=vault+'/store-password';await privateFile(key);await privateFile(password);
 const alias=[direct,original].includes(vault)?'po-puti-direct-release':(await readFile(vault+'/alias','utf8')).trim();
 if(!/^[A-Za-z0-9_.-]{1,100}$/.test(alias))throw Error('Invalid protected signing alias');
 const certificate=new X509Certificate(run('keytool',['-exportcert','-keystore',key,'-storetype','PKCS12','-alias',alias,'-storepass:file',password]));
 if(certificate.fingerprint256.replaceAll(':','').toLowerCase()!==fingerprint)throw Error('Available Android signing key does not match the published RuStore certificate; no replacement key was created');
 await privateFile(stage+'/apksigner.jar');
 const outputs=[...(!testOnly?[['release-aligned.apk','po-puti-release.apk']]:[]),...(!candidateOnly?[['test-aligned.apk','signed-test.apk']]:[])];
 for(const [input,output] of outputs){
  await privateFile(stage+'/'+input);
  if(existsSync(stage+'/'+output))throw Error('Signed output already exists; preserved');
  run('java',['-jar',stage+'/apksigner.jar','sign','--ks',key,'--ks-type','PKCS12','--ks-key-alias',alias,'--ks-pass','file:'+password,'--v4-signing-enabled','false','--out',stage+'/'+output,stage+'/'+input]);
  const verified=run('java',['-jar',stage+'/apksigner.jar','verify','--verbose','--print-certs',stage+'/'+output]).toString();
  const signers=[...verified.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9:]+)\s*$/gm)];
  if(signers.length!==1||signers[0][1].replaceAll(':','').toLowerCase()!==fingerprint)throw Error('Signed output has an unexpected signer');
 }
 await writeFile(stage+'/certificate.pem',certificate.toString()+'\n',{mode:0o600,flag:'wx'});
 console.log('RUSTORE_APK_SIGNED_WITH_EXISTING_KEY '+fingerprint);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{process.umask(0o077);if(process.getuid()!==0)throw Error('Root signing identity required');if(process.argv[4]&&!['--candidate-only','--test-only'].includes(process.argv[4]))throw Error('Invalid signing scope');await signStore(process.argv[2],process.argv[3],{candidateOnly:process.argv[4]==='--candidate-only',testOnly:process.argv[4]==='--test-only'})}catch(error){console.error('RUSTORE_SIGNING_BLOCKED: '+error.message);process.exitCode=1}
