// VK ID authorization code + PKCE. Access/refresh tokens stay in a private .env
// on the existing VPS. The browser receives neither tokens nor the verifier.
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {mkdir,lstat,readFile,open,rename,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {fail} from './lifecycle.mjs';
import {validateVkPublicationToken} from './community-publications-transport.mjs';
import {verifyVkWallUnchangedEdit} from './vk-wall-promotion.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const opaque=s=>typeof s==='string'&&s.length>=20&&s.length<=4096&&/^[\x21-\x7e]+$/.test(s);
const device=s=>typeof s==='string'&&s.length>=1&&s.length<=2048&&/^[\x21-\x7e]+$/.test(s);
const safeCode=e=>/^[a-z][a-z0-9_]{0,80}$/.test(e?.oauthCode||e?.publicationCode||'')?(e.oauthCode||e.publicationCode):'vk_oauth_failed';
const authError=code=>Object.assign(Error('VK authorization failed; credentials redacted'),{oauthCode:code});
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export const VK_OAUTH_CALLBACK='/api/bots/vk/oauth/callback';
const cookieName='__Host-poputi_vk_oauth_flow',cookiePath='/',maxFlows=32;
const bridgeAppId='54885524',webAppId='54973446',candidateLifetime=30*60000;

async function privateRead(path){
 try{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)||s.size>50000)throw authError('vk_oauth_storage_permissions');return await readFile(path,'utf8');}
 catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function privateWrite(path,text){
 const existing=await privateRead(path);void existing;
 const temp=path+'.'+randomBytes(8).toString('hex')+'.tmp';let file;
 try{file=await open(temp,'wx',0o600);await file.writeFile(text);await file.sync();await file.close();file=null;await rename(temp,path);const folder=await open(join(path,'..'),'r');try{await folder.sync()}finally{await folder.close()}}
 finally{if(file)await file.close();await rm(temp,{force:true})}
}

export async function createVkPublicationOAuth(life,{env=process.env,dataDir,fetcher=fetch,onConnected=async()=>{},validate=validateVkPublicationToken}={}){
 let origin='';try{const u=new URL(env.PUBLIC_ORIGIN);if(u.protocol==='https:'&&u.origin===env.PUBLIC_ORIGIN)origin=u.origin;}catch{}
 const clientId=env.VK_OAUTH_CLIENT_ID||'',groupId=String(env.VK_PUBLICATION_GROUP_ID||env.VK_GROUP_ID||''),configured=!!(origin&&/^\d{1,20}$/.test(clientId)&&/^\d{1,15}$/.test(groupId)&&Number(groupId)>0);
 const dir=join(dataDir,'vk-publication-oauth'),credentialFile=join(dir,'credentials.env'),candidateFile=join(dir,'bridge-wall-candidate.json'),promotionFile=join(dir,'bridge-wall-promotion.request'),promotionResult=join(dir,'bridge-wall-promotion-result.json');
 const verifyPostId=String(env.VK_MINIAPP_WALL_VERIFY_POST_ID||'');
 const candidateRequested=env.VK_MINIAPP_WALL_CANDIDATE_ENABLED==='true'&&String(env.VK_MINIAPP_ID)===bridgeAppId&&clientId===webAppId&&/^\d{1,15}$/.test(verifyPostId)&&Number(verifyPostId)>0;
 const bridgeAllowed=env.VK_MINIAPP_WALL_PROMOTION_ENABLED==='true'&&String(env.VK_MINIAPP_ID)===bridgeAppId&&clientId===webAppId&&verifyPostId==='2'&&groupId==='244253179';
 let candidateBusy=false,candidateError='',promotionBusy=false;
 let current=null,refreshFlight=null,activationFlight=null,credentialFlight=Promise.resolve(),timer=null,stopped=false,nextRefresh=0,lastError='',invalidated=false,storeReady=configured,miniBusy=false;
 if(configured)try{
  await mkdir(dir,{recursive:true,mode:0o700});const s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077))throw authError('vk_oauth_storage_permissions');
  const raw=await privateRead(credentialFile);
  if(raw){try{const value=JSON.parse(Buffer.from(parseEnv(raw).VK_PUBLICATION_CREDENTIALS_BASE64||'','base64').toString());const bridge=value.kind==='bridge_wall',mini=value.kind==='miniapp'||bridge,expiry=mini?value.expiresAt===null||Number.isSafeInteger(value.expiresAt)&&value.expiresAt>0:Number.isSafeInteger(value.expiresAt);if((bridge?value.applicationId===bridgeAppId&&String(env.VK_MINIAPP_ID)===bridgeAppId&&clientId===webAppId:value.clientId===clientId)&&value.groupId===groupId&&opaque(value.accessToken)&&expiry&&(mini||opaque(value.refreshToken)&&device(value.deviceId))){current=value;invalidated=!!value.invalidated;}else lastError='vk_oauth_saved_credentials_invalid';}catch{lastError='vk_oauth_saved_credentials_invalid';}}
  life.run("INSERT OR IGNORE INTO background_state(name) VALUES('vk_publication_oauth')");
 }catch(e){storeReady=false;lastError=safeCode(e);try{life.run("INSERT OR IGNORE INTO background_state(name) VALUES('vk_publication_oauth')");life.run("UPDATE background_state SET last_error=? WHERE name='vk_publication_oauth'",lastError);}catch{}}
 const clock=life.clock;
 function serializeCredential(fn){const result=credentialFlight.then(fn);credentialFlight=result.catch(()=>{});return result;}
 const encoded=value=>'VK_PUBLICATION_CREDENTIALS_BASE64='+Buffer.from(JSON.stringify(value)).toString('base64')+'\n';
 function store(value){return serializeCredential(async()=>{await privateWrite(credentialFile,encoded(value));current=value;lastError='';invalidated=!!value.invalidated;nextRefresh=0;});}
 function activate(){if(activationFlight)return activationFlight;activationFlight=(async()=>{if(!current||current.activated)return;await onConnected();await store({...current,activated:true});})().catch(()=>{lastError='vk_oauth_activation_failed';try{heartbeat(lastError)}catch{}}).finally(()=>{activationFlight=null});return activationFlight;}
 function heartbeat(code=''){if(configured)life.run("UPDATE background_state SET last_finished_at=?,last_error=? WHERE name='vk_publication_oauth'",clock(),code);}
 async function tokenRequest(body){
  let response,data;
  try{response=await fetcher('https://id.vk.com/oauth2/auth',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body),redirect:'error',signal:AbortSignal.timeout(10000)});const text=await response.text();if(text.length>2000000)throw Error();data=JSON.parse(text);}
  catch{throw authError('vk_oauth_network_or_response');}
  if(!response.ok||data.error)throw authError(data.error==='invalid_grant'?'vk_oauth_reauthorization_required':response.status===429?'vk_oauth_rate_limited':'vk_oauth_exchange_rejected');
  return data;
 }
 function bundle(data,deviceId,previous){
  const accessToken=data.access_token,refreshToken=data.refresh_token||previous?.refreshToken,seconds=Number(data.expires_in);
  if(!opaque(accessToken)||!opaque(refreshToken)||!device(deviceId)||!Number.isSafeInteger(seconds)||seconds<60||seconds>90*86400)throw authError('vk_oauth_token_response_invalid');
  const scope=Array.isArray(data.scope)?data.scope:typeof data.scope==='string'?data.scope.split(/[\s,]+/):previous?.scope||[];
  // VK ID scope is metadata. Verify the actual user permission mask before storing the grant.
  return {clientId,groupId,accessToken,refreshToken,deviceId,scope,expiresAt:clock()+seconds*1000,updatedAt:clock(),activated:previous?.activated===true};
 }
 async function refresh(){
  if(refreshFlight)return refreshFlight;if(!current)throw authError('vk_oauth_reauthorization_required');
  const before=current;
  refreshFlight=(async()=>{
   try{const data=await tokenRequest({grant_type:'refresh_token',client_id:clientId,refresh_token:before.refreshToken,device_id:before.deviceId,scope:'wall'});const value=bundle(data,before.deviceId,before);if(!value.scope.includes('wall'))await validate(value.accessToken,groupId,{fetcher});if(current===before)await store(value);heartbeat();}
   catch(e){lastError=safeCode(e);nextRefresh=clock()+60000;heartbeat(lastError);throw authError(lastError);}
  })().finally(()=>{refreshFlight=null});return refreshFlight;
 }
 async function accessToken(){
  if(!storeReady||!current)throw authError('vk_oauth_reauthorization_required');
  if(current.kind==='bridge_wall'&&(!bridgeAllowed||!current.activated))throw authError('vk_oauth_reauthorization_required');
  if(current.kind==='miniapp'||current.kind==='bridge_wall'){if(invalidated||current.expiresAt!==null&&current.expiresAt<=clock()+10000)throw authError('vk_oauth_reauthorization_required');return current.accessToken;}
  if((invalidated||current.expiresAt-clock()<300000)&&clock()>=nextRefresh)try{await refresh()}catch{}
  if(invalidated||current.expiresAt<=clock()+10000)throw authError('vk_oauth_reauthorization_required');return current.accessToken;
 }
 function summary(){return {configured:configured&&storeReady,connected:storeReady&&!!current&&(current.kind!=='bridge_wall'||bridgeAllowed&&current.activated)&&(['miniapp','bridge_wall'].includes(current.kind)&&current.expiresAt===null||current.expiresAt>clock())&&!invalidated&&lastError!=='vk_oauth_reauthorization_required',expiresAt:current?.expiresAt||null,authorizationSource:current?.kind==='bridge_wall'?'bridge_wall':current?.kind==='miniapp'?'miniapp':current?'vkid':null,lastError,callbackUri:configured?origin+VK_OAUTH_CALLBACK:null};}
 // Separate diagnostic candidate; never becomes the active Web OAuth credential.
 const candidateConfigured=()=>configured&&storeReady&&candidateRequested;
 async function readCandidate(){
  if(!storeReady)return null;
  const raw=await privateRead(candidateFile);if(!raw)return null;
  let value;try{value=JSON.parse(raw);}catch{throw authError('vk_candidate_storage_invalid');}
  if(!candidateConfigured()||value.applicationId!==bridgeAppId||value.groupId!==groupId||value.verifyPostId!==verifyPostId||!/^([\w-]{43})$/.test(value.candidateId||'')||!opaque(value.accessToken)||!Number.isSafeInteger(value.validUntil)||value.validUntil<=clock()){
   await rm(candidateFile,{force:true});return null;
  }
  return value;
 }
 async function candidateStatus(){
  if(!candidateConfigured())return {configured:false,candidateVerified:false,writeVerified:false};
  let value=null;try{value=await readCandidate();}catch(e){candidateError=safeCode(e);}
  return {configured:true,candidateVerified:!!value,writeVerified:false,candidateId:value?.candidateId||null,candidateValidUntil:value?.validUntil||null,expiresAt:value?.expiresAt||null,lastError:candidateError};
 }
 async function verifyMiniAppCandidate(access,{expires}={}){
  if(!candidateConfigured())throw authError('vk_candidate_not_configured');
  if(!opaque(access))throw authError('vk_miniapp_token_invalid');
  let expiresAt=null;if(expires!==undefined&&expires!==null){if(!Number.isSafeInteger(expires)||expires<0||expires>253402300799)throw authError('vk_miniapp_expiry_invalid');if(expires){expiresAt=expires*1000;if(expiresAt<=clock()+10000)throw authError('vk_oauth_reauthorization_required');}}
  if(candidateBusy||promotionBusy)throw authError('vk_oauth_callback_busy');
  candidateBusy=true;
  try{
   // Discard any stale candidate before a new explicit attempt; never touch credentials.env.
   await privateRead(candidateFile);await rm(candidateFile,{force:true});
   await validate(access,groupId,{fetcher,applicationId:bridgeAppId,verifyPostId});
   const validUntil=Math.min(expiresAt??Infinity,clock()+candidateLifetime);
   if(validUntil<=clock()+10000)throw authError('vk_oauth_reauthorization_required');
   await privateWrite(candidateFile,JSON.stringify({kind:'bridge-wall-diagnostic',candidateId:randomBytes(32).toString('base64url'),applicationId:bridgeAppId,groupId,verifyPostId,accessToken:access,expiresAt,validUntil,writeVerified:false}));
   candidateError='';return await candidateStatus();
  }catch(e){candidateError=safeCode(e);throw authError(candidateError);}
  finally{candidateBusy=false;}
 }
 // The only promotion entry is a one-shot 0600 operator marker, never HTTP.
 async function promoteCandidateIfRequested(){
  if(!storeReady||promotionBusy||candidateBusy||miniBusy||callbackBusy||activationFlight||refreshFlight)return;
  promotionBusy=true;
  let raw;try{raw=await privateRead(promotionFile);}catch(e){promotionBusy=false;throw e;}
  if(!raw||candidateBusy||miniBusy||callbackBusy||activationFlight||refreshFlight){promotionBusy=false;return;}
  miniBusy=true;
  try{await rm(promotionFile,{force:true});}catch(e){promotionBusy=false;miniBusy=false;throw e;} // consume before any external write
  if(!candidateConfigured()||!bridgeAllowed){promotionBusy=false;miniBusy=false;return;}
  let installed=false,result={status:'failed',at:clock(),code:'vk_promotion_failed'};
  try{
   await privateWrite(promotionResult,JSON.stringify({status:'processing',at:clock()}));
   const marker=JSON.parse(raw),candidate=await readCandidate();
   if(!candidate||marker?.confirm!=='verify-same-post-and-promote'||marker.candidateId!==candidate.candidateId||marker.applicationId!==bridgeAppId||marker.groupId!==groupId||marker.postId!==verifyPostId)throw authError('vk_promotion_request_invalid');
   // Never replace an unrelated existing credential or operate while the queue is active.
   if(current||await privateRead(credentialFile))throw authError('vk_promotion_existing_credential');
   if(life.get("SELECT enabled FROM community_publication_settings WHERE platform='vk'")?.enabled!==0)throw authError('vk_promotion_queue_not_paused');
   await validate(candidate.accessToken,groupId,{fetcher,applicationId:bridgeAppId,verifyPostId});
   if(candidate.validUntil<=clock()+10000)throw authError('vk_promotion_candidate_expired');
   await verifyVkWallUnchangedEdit(candidate.accessToken,groupId,verifyPostId,{fetcher});
   if(candidate.validUntil<=clock()+10000)throw authError('vk_promotion_candidate_expired');
   const value={kind:'bridge_wall',applicationId:bridgeAppId,groupId,accessToken:candidate.accessToken,expiresAt:candidate.expiresAt,scope:['wall'],updatedAt:clock(),activated:false};
   // Until activated:true is persisted, accessToken() refuses to serve the new credential.
   installed=true;await store(value);
   await onConnected();
   result={status:'promoted',at:clock(),code:'',applicationId:bridgeAppId,writeVerified:true};
   await rm(candidateFile,{force:true});await privateWrite(promotionResult,JSON.stringify(result));
   await store({...value,activated:true});heartbeat();
  }catch(e){
   if(installed){
    // No earlier credential was present; stop VK before discarding the failed staging credential.
    try{life.run("UPDATE community_publication_settings SET enabled=0 WHERE platform='vk'");}catch{}
    try{await rm(credentialFile,{force:true});}catch{}
    current=null;invalidated=true;
   }
   result={status:'failed',at:clock(),code:safeCode(e)};candidateError=result.code;
   await privateWrite(promotionResult,JSON.stringify(result));
  }finally{promotionBusy=false;miniBusy=false;}
 }
 async function connectMiniApp(access,{expires}={}){
  if(!configured||!storeReady)throw authError('vk_oauth_reauthorization_required');
  if(!opaque(access))throw authError('vk_miniapp_token_invalid');
  let expiresAt=null;if(expires!==undefined&&expires!==null){if(!Number.isSafeInteger(expires)||expires<0||expires>253402300799)throw authError('vk_miniapp_expiry_invalid');if(expires){expiresAt=expires*1000;if(expiresAt<=clock()+10000)throw authError('vk_oauth_reauthorization_required');}}
  if(miniBusy||callbackBusy)throw authError('vk_oauth_callback_busy');miniBusy=true;
  try{
   await validate(access,groupId,{fetcher,applicationId:clientId});
   if(refreshFlight)try{await refreshFlight}catch{}
   await store({kind:'miniapp',clientId,groupId,accessToken:access,scope:['wall'],expiresAt,expiryReported:expires!==undefined&&expires!==null,updatedAt:clock(),activated:false});
   await activate();if(!current.activated)throw authError('vk_oauth_activation_failed');heartbeat();return status();
  }catch(e){if(!current?.activated){lastError=safeCode(e);heartbeat(lastError);}throw authError(safeCode(e));}
  finally{miniBusy=false;}
 }
 async function cleanFlows(){
  const active=[];for(const name of await readdir(dir)){if(!/^[\w-]{43}\.json$/.test(name))continue;const path=join(dir,name);let flow;try{flow=JSON.parse(await privateRead(path)||'null')}catch{throw authError('vk_oauth_flow_storage_invalid');}
   if(!flow||flow.expiresAt<=clock())await rm(path,{force:true});else active.push(flow);
  }return active;
 }
 function cookie(req){const value=String(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';return /^[\w-]{43}$/.test(value)?value:'';}
 function setCookie(res,id){res.setHeader('set-cookie',cookieName+'='+id+'; Path='+cookiePath+'; HttpOnly; Secure; SameSite=Lax; Max-Age=900');}
 async function start(req,res){
  if(summary().connected)return {connected:true};
  if((await cleanFlows()).length>=maxFlows)throw fail('Слишком много попыток подключения. Повторите позже.',429);
  const id=randomBytes(32).toString('base64url'),state=randomBytes(32).toString('base64url'),verifier=randomBytes(32).toString('base64url');
  await privateWrite(join(dir,id+'.json'),JSON.stringify({id,stateHash:hash(state),verifier,expiresAt:clock()+900000,phase:'pending'}));setCookie(res,id);
  const url=new URL('https://id.vk.com/authorize');for(const [k,v] of Object.entries({client_id:clientId,response_type:'code',redirect_uri:origin+VK_OAUTH_CALLBACK,scope:'wall',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}))url.searchParams.set(k,v);
  return {authorizationUrl:url.href};
 }
 let callbackFlight=null,callbackBusy=false,startFlight=Promise.resolve();
 function serialStart(req,res){const result=startFlight.then(()=>start(req,res));startFlight=result.catch(()=>{});return result;}
 async function callback(req,res,url){
  const id=cookie(req),state=url.searchParams.get('state')||'',path=join(dir,id+'.json');
  if(!id||!/^[\w-]{43}$/.test(state)||url.searchParams.getAll('state').length!==1)throw authError('vk_oauth_state_invalid');
  const flow=JSON.parse(await privateRead(path)||'null');
  if(!flow||flow.phase!=='pending'||flow.expiresAt<=clock()||!same(flow.stateHash,hash(state)))throw authError('vk_oauth_state_invalid');
  if(callbackBusy||miniBusy)throw authError('vk_oauth_callback_busy');
  const code=url.searchParams.get('code')||'',deviceId=url.searchParams.get('device_id')||'';
  if(url.searchParams.has('error')){flow.phase='failed';flow.error=url.searchParams.get('error')==='invalid_scope'?'vk_oauth_wall_scope_missing':'vk_oauth_permission_denied';delete flow.verifier;await privateWrite(path,JSON.stringify(flow));throw authError(flow.error);}
  if(!opaque(code)||!device(deviceId)||url.searchParams.getAll('code').length!==1||url.searchParams.getAll('device_id').length!==1)throw authError('vk_oauth_callback_invalid');
  callbackBusy=true;
  callbackFlight=(async()=>{
   try{
    flow.phase='exchanging';await privateWrite(path,JSON.stringify(flow));
    const data=await tokenRequest({grant_type:'authorization_code',client_id:clientId,code_verifier:flow.verifier,redirect_uri:origin+VK_OAUTH_CALLBACK,code,device_id:deviceId});
    const value=bundle(data,deviceId);await validate(value.accessToken,groupId,{fetcher});
    if(refreshFlight)try{await refreshFlight}catch{}await store(value);await activate();if(!current.activated)throw authError('vk_oauth_activation_failed');heartbeat();
    flow.phase='connected';flow.error='';delete flow.verifier;await privateWrite(path,JSON.stringify(flow));
   }catch(e){flow.phase='failed';flow.error=safeCode(e);delete flow.verifier;await privateWrite(path,JSON.stringify(flow));lastError=flow.error;heartbeat(lastError);throw authError(flow.error);}
  })().finally(()=>{callbackFlight=null;callbackBusy=false});await callbackFlight;
 }
 function status(){
  const row=env.VK_OAUTH_VERIFY_RIDE_ID?life.get("SELECT status,remote_url,last_error,post_id FROM community_publications WHERE platform='vk' AND target=? AND ride_id=?",'-'+groupId,env.VK_OAUTH_VERIFY_RIDE_ID):null;
  return {...summary(),publishingEnabled:life.get("SELECT enabled FROM community_publication_settings WHERE platform='vk'")?.enabled===1,publication:row?{status:row.status,url:row.remote_url||null,error:row.last_error||null}:null};
 }
 function page(res,successPage=false,error=''){
  const nonce=randomBytes(18).toString('base64url');
  res.setHeader('content-type','text/html; charset=utf-8');res.setHeader('cache-control','no-store');res.setHeader('referrer-policy','no-referrer');
  res.setHeader('content-security-policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  const wallDenied=['vk_wall_scope_required','vk_oauth_wall_scope_missing'].includes(error);
  const reason=error==='vk_api_1051'?'VK ID не предоставил совместимое API-право стены. Не повторяйте этот способ авторизации; необходимо другое подтверждение, поддерживаемое ВК.':wallDenied?'ВК не предоставил право публикации на стене (wall). Автопубликация не подключена. Уточните в поддержке ВК доступность wall.post для вашего Web-приложения.':
   error==='vk_community_admin_rights_required'?'Войдите под аккаунтом администратора группы «По пути».':
   error.endsWith('_ip_restricted')?'ВК ограничил использование ключа по IP. Сервер не может публиковать поездки.':
   error==='vk_oauth_state_invalid'?'Сеанс истёк или уже использован. Начните подключение в одной вкладке браузера.':
   error==='vk_oauth_permission_denied'?'ВК отклонил запрос доступа.':
   error.startsWith('vk_api_')?'ВК отклонил проверку прав ключа.':'Подключение не завершено.';
  const message=error?reason+' Код ошибки — '+error+'.':successPage?'Аккаунт ВКонтакте подключён. Проверяем объявление…':'Разрешите приложению «По пути» публиковать и обновлять поездки в выбранном сообществе. Войдите под аккаунтом администратора сообщества.';
  const script=`${error?"history.replaceState(null,'','/vk-connect');":""}const b=document.querySelector('button'),p=document.querySelector('p'),a=document.querySelector('a');b.onclick=async()=>{b.disabled=true;try{const r=await fetch('/api/bots/vk/oauth/start',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),d=await r.json();if(!r.ok)throw Error();if(d.connected){location.href='/vk-connected';return}location.href=d.authorizationUrl}catch{p.textContent='Не удалось начать подключение. Повторите позже.';b.disabled=false}};${successPage?"let attempts=0;async function poll(){try{const r=await fetch('/api/bots/vk/oauth/status',{cache:'no-store'}),d=await r.json();if(d.connected&&d.publishingEnabled===false){p.textContent='Подключение сохранено. Публикации приостановлены в кабинете администратора.';return}if(d.publication?.url){const u=new URL(d.publication.url);if(u.protocol==='https:'&&u.hostname==='vk.com'){a.href=u.href;a.hidden=false}if(d.publication.status==='published'){p.textContent='Объявление опубликовано. Новые поездки будут появляться автоматически.';return}}if(d.lastError){p.textContent='Требуется повторное подключение ВКонтакте.';b.hidden=false;return}}catch{}if(++attempts<90)setTimeout(poll,1000);else p.textContent='Подключение сохранено. Статус объявления доступен в кабинете администратора.'}poll();":""}`;
  res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Подключение ВКонтакте — По пути</title><style nonce="${nonce}">body{font:18px system-ui;max-width:620px;margin:60px auto;padding:24px;color:#172536}button,a{display:block;margin-top:24px;padding:16px;background:#087cff;color:white;border:0;border-radius:12px;text-align:center;text-decoration:none}button{font:inherit;width:100%;cursor:pointer}button:disabled{opacity:.5}[hidden]{display:none}</style><h1>По пути · ВКонтакте</h1><p>${message}</p><button ${(successPage&&!error)||wallDenied||error.endsWith('_ip_restricted')?'hidden':''}>Подключить ВКонтакте</button><a hidden rel="noreferrer noopener" target="_blank">Открыть объявление ВКонтакте</a><script nonce="${nonce}">${script}</script></html>`);
 }
 function matches(path){return ['/vk-connect','/vk-connected',VK_OAUTH_CALLBACK,'/api/bots/vk/oauth/start','/api/bots/vk/oauth/status'].includes(path);}
 async function handle(req,res,url,{readBody,send,rate}){
  if(!matches(url.pathname))return false;if(!configured||!storeReady)throw fail('Подключение ВКонтакте ещё не настроено',503);
  res.setHeader('cache-control','no-store');res.setHeader('referrer-policy','no-referrer');
  if(url.pathname==='/api/bots/vk/oauth/start'&&req.method==='POST'){rate();await readBody(req);send(res,await serialStart(req,res));return true;}
  if(url.pathname===VK_OAUTH_CALLBACK&&req.method==='GET'){
   try{await callback(req,res,url);res.writeHead(303,{location:'/vk-connected'});res.end();}catch(e){page(res,false,safeCode(e));}return true;
  }
  if(url.pathname==='/api/bots/vk/oauth/status'&&req.method==='GET'){send(res,status());return true;}
  if(['/vk-connect','/vk-connected'].includes(url.pathname)&&req.method==='GET'){page(res,url.pathname==='/vk-connected');return true;}
  throw fail('Метод не поддерживается',405);
 }
 async function kick(){if(stopped||!configured)return;try{
  heartbeat(lastError);if(!storeReady)return;
  if(!candidateBusy&&!promotionBusy)try{await readCandidate();await promoteCandidateIfRequested();}catch(e){candidateError=safeCode(e);}
  if(current?.kind==='bridge_wall'){if(!promotionBusy&&(!bridgeAllowed||!current.activated||invalidated||current.expiresAt!==null&&current.expiresAt<=clock())){life.run("UPDATE community_publication_settings SET enabled=0 WHERE platform='vk'");lastError='vk_oauth_reauthorization_required';heartbeat(lastError);}return;}
  if(current?.kind==='miniapp'){if(invalidated||current.expiresAt!==null&&current.expiresAt<=clock()){lastError='vk_oauth_reauthorization_required';heartbeat(lastError);return;}if(!current.activated)await activate();return;}
  if(current&&!current.activated)await activate();if(current&&(invalidated||current.expiresAt-clock()<300000)&&clock()>=nextRefresh)await refresh().catch(()=>{});
 }catch{lastError='vk_oauth_worker_failed';try{heartbeat(lastError)}catch{}console.error('[vk-publication-oauth] worker_failed');}}
 function startTimer(){if(configured&&!timer){timer=setInterval(kick,60000);timer.unref();kick();}}
 async function stop(){stopped=true;if(timer)clearInterval(timer);if(refreshFlight)try{await refreshFlight}catch{}if(activationFlight)try{await activationFlight}catch{}await credentialFlight;}
 function invalidate(token,code=5){return serializeCredential(async()=>{if(!storeReady||!current||current.accessToken!==token||code!==5&&current.kind!=='bridge_wall')return false;invalidated=true;current.invalidated=true;if(current.kind==='bridge_wall')life.run("UPDATE community_publication_settings SET enabled=0 WHERE platform='vk'");lastError='vk_oauth_reauthorization_required';nextRefresh=0;await privateWrite(credentialFile,encoded(current));heartbeat(lastError);return true;});}
 return {configured:configured&&storeReady,hasCredential:()=>storeReady&&!!current,accessToken,summary,status,handle,matches,start:startTimer,stop,kick,invalidate,connectMiniApp,candidateConfigured,candidateStatus,verifyMiniAppCandidate};
}
