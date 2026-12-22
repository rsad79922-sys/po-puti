// Temporary, forced-command SSH upload to the owner's VPS. No arbitrary commands.
// Never accesses account/trip data or Android/API signing keys.
import {readFile,writeFile,lstat,mkdir,rename,unlink,chmod} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const root='/var/lib/po-puti-rustore-builds';
const script=root+'/receive-original-apk-once.mjs';
const keyPath=root+'/original-upload-public-key.txt';
const authorized='/root/.ssh/authorized_keys';
export const expectedSHA='c73c4bfa1708f8364fde86b77b128668f83cbfb209791e42faef518f9ffddbcc';
export const expectedBytes=10905192;
export async function collectOriginal(input){
 const hash=createHash('sha256'),chunks=[];let size=0;
 for await(const chunk of input){size+=chunk.length;if(size>expectedBytes)throw Error('Original APK exceeded exact permitted size');chunks.push(chunk);hash.update(chunk)}
 if(size!==expectedBytes||hash.digest('hex')!==expectedSHA)throw Error('Original APK differs from owner-provided verified bytes');
 return Buffer.concat(chunks);
}
async function privateRegular(path){const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o077)!==0)throw Error('Unsafe upload control file')}
async function publicKey(){await privateRegular(keyPath);const key=(await readFile(keyPath,'utf8')).trim();if(!/^ssh-ed25519 [A-Za-z0-9+/=]+ po-puti-baseline-once$/.test(key))throw Error('Invalid scoped public key');return key}
async function main(){
 process.umask(0o077);if(process.getuid()!==0)throw Error('Protected root upload only');
 await privateRegular(script);const key=await publicKey();await privateRegular(authorized);
 const mode=process.argv[2];
 if(mode==='cleanup'){
  const current=await readFile(authorized,'utf8');
  await writeFile(authorized,current.split('\n').filter(line=>!line.includes(key)).join('\n'),{mode:0o600});
  console.log('ONE_TIME_UPLOAD_KEY_REMOVED');return;
 }
 if(mode==='install'){
  const text=await readFile(authorized,'utf8');if(text.includes(key))throw Error('Scoped upload key already installed; do not extend its lifetime');
  const until=new Date(Date.now()+20*60*1000).toISOString().replaceAll(/[-:T]/g,'').replace(/\.\d{3}Z$/,'Z');
  const entry=`restrict,expiry-time="${until}",command="node ${script} receive" ${key}`;
  await writeFile(authorized,text.replace(/\n?$/,'\n')+entry+'\n',{mode:0o600});
  console.log('ONE_TIME_ORIGINAL_UPLOAD_READY expires='+until+' sha256='+expectedSHA);return;
 }
 if(mode!=='receive')throw Error('Unsupported original-upload mode');
 const timer=setTimeout(()=>{console.error('Original upload timed out');process.exit(1)},120000);
 let temporary;
 try{
  await writeFile(root+'/original-upload.lock','receiving\n',{mode:0o600,flag:'wx'});
  const bytes=await collectOriginal(process.stdin);
  const destination=root+'/owner-provided-original.apk';
  try{const prior=await readFile(destination);if(createHash('sha256').update(prior).digest('hex')!==expectedSHA)throw Error('Existing original APK differs; preserved')}
  catch(error){if(error.code!=='ENOENT')throw error;temporary=destination+'.'+randomUUID()+'.next';await writeFile(temporary,bytes,{mode:0o600,flag:'wx'});await rename(temporary,destination);temporary=null}
  await chmod(destination,0o600);
  await writeFile(root+'/owner-provided-original.json',JSON.stringify({source:'owner-library',apkSHA256:expectedSHA,bytes:expectedBytes,activeStoreEquivalent:false})+'\n',{mode:0o600});
  console.log('OWNER_ORIGINAL_APK_RECEIVED '+expectedSHA);
 }finally{
  clearTimeout(timer);if(temporary)await unlink(temporary).catch(()=>{});
  const current=await readFile(authorized,'utf8');
  await writeFile(authorized,current.split('\n').filter(line=>!line.includes(key)).join('\n'),{mode:0o600});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)try{await main()}catch(error){console.error('ORIGINAL_APK_TRANSFER_FAILED: '+error.message);process.exitCode=1}
