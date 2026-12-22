// Console authentication keys are NOT Android signing keys. No credential logging.
import {createPrivateKey,sign} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectApk} from './inspect-android-apk.mjs';

export const STORE_PACKAGE='ru.vputipoputka.poputi';
export const API_ORIGIN='https://public-api.rustore.ru';
export function authentication(keyId,privateKey,timestamp=new Date().toISOString()){
 if(!/^[A-Za-z0-9_-]{1,200}$/.test(keyId||''))throw Error('RUSTORE_KEY_ID is missing or invalid');
 let key;try{
  const text=(privateKey||'').trim().replaceAll('\\n','\n');
  key=text.startsWith('-----BEGIN ')?createPrivateKey(text):createPrivateKey({key:Buffer.from(text,'base64'),format:'der',type:'pkcs8'});
  if(key.asymmetricKeyType!=='rsa')throw Error();
 }catch{throw Error('RUSTORE_PRIVATE_KEY is missing or not an RSA private key')}
 return {keyId,timestamp,signature:sign('RSA-SHA512',Buffer.from(keyId+timestamp),key).toString('base64')};
}
export class RuStoreApi {
 constructor({keyId=process.env.RUSTORE_KEY_ID,privateKey=process.env.RUSTORE_PRIVATE_KEY,origin=process.env.RUSTORE_API_ORIGIN||API_ORIGIN,fetcher=fetch,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),minimumGapMs=0}={}){
  if(!['https://public-api.rustore.ru','https://public-api-m.rustore.ru'].includes(origin))throw Error('Unapproved RuStore API origin');
  if(!Number.isFinite(minimumGapMs)||minimumGapMs<0||minimumGapMs>60000)throw Error('Invalid API pacing');
  Object.assign(this,{keyId,privateKey,origin,fetcher,now,sleep,minimumGapMs});this.token=null;this.expires=0;this.nextRequestAt=0;
 }
 async request(path,{method='GET',body,authenticated=true,rateRetry=0}={}){
  if(!/^\/public\/[A-Za-z0-9/?=&._-]+$/.test(path))throw Error('Invalid RuStore API path');
  if(authenticated&&(!this.token||this.expires<this.now())){
   const auth=await this.request('/public/auth/',{method:'POST',authenticated:false,body:authentication(this.keyId,this.privateKey,new Date(this.now()).toISOString())});
   if(typeof auth?.jwe!=='string'||!auth.jwe||auth.jwe.length>32000)throw Error('RuStore returned no authentication token');
   this.token=auth.jwe;this.expires=this.now()+Math.min(750,Number(auth.ttl)||750)*1000;
  }
  const pace=Math.max(0,this.nextRequestAt-Date.now());if(pace)await this.sleep(pace);this.nextRequestAt=Date.now()+this.minimumGapMs;
  let response;try{response=await this.fetcher(this.origin+path,{method,headers:{...(authenticated?{'Public-Token':this.token}:{}),...(body===undefined||body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(180000)})}catch(error){
   const safeCodes=['ENOTFOUND','ECONNREFUSED','ECONNRESET','EAI_AGAIN','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'];
   const reason=safeCodes.includes(error.cause?.code)?error.cause.code:'NETWORK_OR_TLS';
   throw Error('RuStore API connection failed: '+reason+' (response and credentials suppressed)');
  }
  let data;try{const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>8*1024*1024)throw Error();chunks.push(chunk)}data=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw Error('RuStore API returned an invalid response')}
  const moderationQuota=typeof data.message==='string'&&/одновременно модерируемых/i.test(data.message);
  if(response.status===429&&rateRetry===0&&!moderationQuota){
   const header=response.headers.get('retry-after');
   const delay=header&&/^\d+$/.test(header)?Number(header)*1000:header&&Number.isFinite(Date.parse(header))?Math.max(0,Date.parse(header)-Date.now()):10000;
   if(Number.isFinite(delay)&&delay<=300000){
    console.log('RUSTORE_RATE_LIMIT_RETRY '+method+' '+path+' delayMs='+Math.max(1000,delay));
    await this.sleep(Math.max(1000,delay));
    return this.request(path,{method,body,authenticated,rateRetry:1});
   }
  }
  if(!response.ok||data.code!=='OK'){
   const code=/^[A-Z_]{1,64}$/.test(data?.code||'')?data.code:'REJECTED';
   let hint='';
   if(/^\/public\/v\d+\/application\//.test(path)&&[400,409,429].includes(response.status)&&typeof data.message==='string'){
    // Application validation/rate-limit text only; never authentication payloads,
    // JWT/JWE, credentials or arbitrary provider response bodies.
    const text=data.message;
    if(!/token|jwe|jwt|password|private.?key|signature|токен|парол|приватн/i.test(text))hint='; '+text.replace(/[\r\n\x00-\x1f]/g,' ').slice(0,300);
   }
   throw Error('RuStore API HTTP '+response.status+' '+code+' '+method+' '+path+' (credentials suppressed)'+hint);
  }
  return data.body;
 }
 async versions(){
  const versions=[];
  for(let page=0;page<100;page++){
   const result=await this.request(`/public/v1/application/${STORE_PACKAGE}/version?page=${page}&size=100`);
   if(!Array.isArray(result?.content))throw Error('RuStore versions response is incomplete');
   versions.push(...result.content);
   if(page+1>=result.totalPages||result.content.length<100)return versions;
  }
  throw Error('RuStore versions pagination limit exceeded');
 }
 async detail(id){if(!/^\d+$/.test(String(id)))throw Error('Invalid RuStore version ID');return this.request(`/public/v2/application/${STORE_PACKAGE}/version/${id}`)}
}
export function releasePlan(versions,{minimumCode=11,sourceSha}={}){
 if(!Array.isArray(versions)||!versions.length)throw Error('Published RuStore application has no versions');
 const records=versions.map(v=>{
  const code=Number(v.versionCode);
  if(!Number.isSafeInteger(code)||code<1||code>=2100000000||!/^\d+$/.test(String(v.versionId)))throw Error('RuStore version identity is invalid');
  if(!['ACTIVE','PARTIAL_ACTIVE','READY_FOR_PUBLICATION','PREVIOUS_ACTIVE','ARCHIVED','REJECTED_BY_MODERATOR','TAKEN_FOR_MODERATION','MODERATION','AUTO_CHECK','AUTO_CHECK_FAILED','DRAFT'].includes(v.versionStatus))throw Error('Unknown RuStore status; release requires review');
  return {versionId:v.versionId,versionCode:code,versionName:String(v.versionName||''),status:String(v.versionStatus||''),publishType:String(v.publishType||'')};
 });
 const active=records.filter(v=>['ACTIVE','PARTIAL_ACTIVE'].includes(v.status)).sort((a,b)=>b.versionCode-a.versionCode)[0];
 if(!active)throw Error('No active published RuStore version found');
 return {package:STORE_PACKAGE,active,versions:records,nextVersionCode:Math.max(minimumCode,...records.map(v=>v.versionCode))+1,...(sourceSha?{sourceSha}:{})};
}
export async function downloadApk(url,destination,{fetcher=fetch}={}){
 let parsed;try{parsed=new URL(url)}catch{throw Error('RuStore APK URL is invalid')}
 if(parsed.protocol!=='https:'||parsed.username||parsed.password||!/(^|\.)rustore\.ru$/.test(parsed.hostname))throw Error('RuStore APK download host requires explicit review');
 // Public file URL only: never forward Public-Token to a CDN or follow redirects.
 const response=await fetcher(parsed,{redirect:'error',signal:AbortSignal.timeout(180000)});
 if(!response.ok)throw Error('Published APK download failed');
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;if(size>300*1024*1024)throw Error('Published APK is too large');chunks.push(chunk)}
 if(size<1024)throw Error('Published APK is empty');
 await writeFile(destination,Buffer.concat(chunks),{mode:0o600});
}
export async function inspectStore({directory='out/rustore',api=new RuStoreApi(),sourceSha=process.env.GITHUB_SHA}={}){
 await mkdir(directory,{recursive:true});
 const apps=await api.request(`/public/v1/application?appPackage=${STORE_PACKAGE}&pagination=true&pageSize=100`);
 const app=apps?.content?.find(a=>a.packageName===STORE_PACKAGE);
 if(!app)throw Error('The API key cannot access the published package '+STORE_PACKAGE);
 const plan=releasePlan(await api.versions(),{sourceSha});
 const detail=await api.detail(plan.active.versionId);
 await writeFile(resolve(directory,'inspection.json'),JSON.stringify({...plan,appId:app.appId,signatureVerified:false},null,2)+'\n');
 console.log('RUSTORE_PUBLIC_VERSION_PLAN '+JSON.stringify({...plan,appId:app.appId}));
 const files=(detail.fileUids||[]).filter(f=>f.type==='APK'&&f.fileUrl);
 if(!files.length){console.log('::warning::RuStore metadata access verified, but the API exposes no published APK. Signature remains unverified; release signing/upload stays blocked until a protected baseline APK is supplied.');return {...plan,appId:app.appId,signatureVerified:false}}
 const apk=resolve(directory,'published.apk');await downloadApk(files[0].fileUrl,apk);
 const published=await inspectApk(apk);
 if(published.package!==STORE_PACKAGE||published.versionCode!==plan.active.versionCode||!published.singleSigner||published.debuggable)throw Error('Published APK identity does not match the active RuStore version');
 const result={...plan,appId:app.appId,published};
 await writeFile(resolve(directory,'inspection.json'),JSON.stringify(result,null,2)+'\n');
 console.log('RUSTORE_READ_ONLY_INSPECTION '+JSON.stringify(result));return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{if(process.argv[2]!=='inspect')throw Error('Usage: rustore-api.mjs inspect');await inspectStore()}
 catch(error){console.error('RUSTORE_INSPECTION_FAILED: '+error.message);process.exitCode=1}
}
