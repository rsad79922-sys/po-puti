// Prepare public VK ID/PKCE connection on the existing VPS; no token is issued
// or printed. The owner subsequently authorizes at the public connection page.
import {readFile,mkdir,lstat,copyFile,chmod,writeFile} from 'node:fs/promises';
import {DatabaseSync,backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {readBotEnv,writeBotEnv,normalizeVkGroupId} from './configure-bots.mjs';
import {publicationRideId,enqueueCommunityRide} from '../server/community-publications.mjs';
import {lifecycle} from '../server/lifecycle.mjs';
import {VK_OAUTH_CALLBACK} from '../server/vk-publication-oauth.mjs';
const fail=code=>Object.assign(Error('VK OAuth preparation failed; credentials redacted'),{code});
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('root_required');
 let raw='';for await(const chunk of process.stdin){raw+=chunk;if(raw.length>20000)throw fail('input_too_large');}const input=JSON.parse(raw);
 // Explicit migration only: rotate:<current Mini App>:<new Web client>:<unchanged group>.
 const rotation=/^rotate:(\d{1,20}):(\d{1,20}):(\d{1,15})$/.exec(input.vkApplicationId);
 if(rotation)input.vkApplicationId=rotation[2];
 if(input.channels!=='vk'||!/^\d{1,20}$/.test(input.vkApplicationId||''))throw fail('vk_application_id_required');
 const miniOrigin=input.vkMiniAppOrigin||'';
 if(miniOrigin){let url;try{url=new URL(miniOrigin)}catch{throw fail('vk_miniapp_origin_invalid')}if(url.protocol!=='https:'||url.origin!==miniOrigin)throw fail('vk_miniapp_origin_invalid');}
 const path='/etc/po-puti/po-puti.env',text=await readFile(path,'utf8'),dataDir=readBotEnv(text,'DATA_DIR'),origin=readBotEnv(text,'PUBLIC_ORIGIN');
 if(!dataDir.startsWith('/')||!origin.startsWith('https://')||new URL(origin).origin!==origin)throw fail('existing_configuration_invalid');
 if(spawnSync('systemctl',['is-active','--quiet','po-puti'],{stdio:'ignore'}).status!==0)throw fail('application_not_running');
 try{await lstat('/opt/po-puti/server/vk-publication-oauth.mjs')}catch{throw fail('deploy_vk_server_oauth_first');}
 if(miniOrigin)try{await lstat('/opt/po-puti/server/vk-miniapp.mjs');await lstat('/opt/po-puti/node_modules/@vkontakte/vk-bridge/dist/browser.min.js')}catch{throw fail('deploy_vk_miniapp_first');}
 const groupId=normalizeVkGroupId(input.vkGroupId||readBotEnv(text,'VK_GROUP_ID'));if(!groupId)throw fail('vk_community_required');
 const previousClient=readBotEnv(text,'VK_OAUTH_CLIENT_ID'),previousGroup=readBotEnv(text,'VK_PUBLICATION_GROUP_ID');
 if(rotation){
  if(miniOrigin||previousClient!==rotation[1]||previousClient!==readBotEnv(text,'VK_MINIAPP_ID')||
     previousClient===rotation[2]||previousGroup!==rotation[3]||groupId!==previousGroup)
   throw fail('rotation_source_mismatch');
  try{await lstat(join(dataDir,'vk-publication-oauth','credentials.env'));throw fail('rotation_existing_credentials');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  if(readBotEnv(text,'VK_WALL_TOKEN'))throw fail('rotation_existing_wall_token');
 }else if(previousClient&&previousClient!==input.vkApplicationId||previousGroup&&previousGroup!==groupId)throw fail('explicit_provider_rotation_required');
 const db=new DatabaseSync(join(dataDir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 try{
  const rideId=input.rideReference?publicationRideId(input.rideReference,origin):'';
  if(input.rideReference&&(!rideId||!db.prepare('SELECT id FROM rides WHERE id=?').get(rideId)))throw fail('real_ride_reference_invalid');
  const folder=join('/var/backups/po-puti','vk-oauth-'+randomUUID());await mkdir(folder,{recursive:true,mode:0o700});
  await backup(db,join(folder,'before-oauth.sqlite'));const checked=new DatabaseSync(join(folder,'before-oauth.sqlite'),{readOnly:true});try{if(checked.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw fail('backup_integrity_failed')}finally{checked.close()}
  const credential=join(dataDir,'vk-publication-oauth','credentials.env');
  try{const s=await lstat(credential);if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077))throw fail('credential_permissions_invalid');await copyFile(credential,join(folder,'credentials-before.env'));await chmod(join(folder,'credentials-before.env'),0o600);}catch(e){if(e.code!=='ENOENT')throw e;}
  const oldMode=(await lstat(path)).mode&0o777,values={VK_OAUTH_CLIENT_ID:input.vkApplicationId,VK_PUBLICATION_GROUP_ID:groupId,...(miniOrigin?{VK_MINIAPP_ID:input.vkApplicationId,VK_MINIAPP_ORIGIN:miniOrigin}:{}),...(rideId?{VK_OAUTH_VERIFY_RIDE_ID:rideId}:{})};
  const saved=await writeBotEnv(path,values,folder);
  let connected=false;
  try{
   if(spawnSync('systemctl',['restart','po-puti'],{stdio:'ignore'}).status!==0)throw fail('restart_failed');
   let healthy=false;for(let n=0;n<20;n++){try{const r=await fetch('http://127.0.0.1:'+(readBotEnv(text,'PORT')||8080)+'/api/bots/vk/oauth/status',{signal:AbortSignal.timeout(2000)}),state=await r.json();if(r.ok&&state.configured){healthy=true;connected=state.connected===true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
   if(!healthy)throw fail('oauth_health_failed');
   if(miniOrigin){
    const root='http://127.0.0.1:'+(readBotEnv(text,'PORT')||8080),page=await fetch(root+'/vk-miniapp/',{signal:AbortSignal.timeout(3000)});
    if(!page.ok||page.headers.has('x-frame-options')||!page.headers.get('content-security-policy')?.includes('frame-ancestors https://vk.ru')||!(await page.text()).includes('miniapp-config'))throw fail('miniapp_health_failed');
    for(const asset of ['bridge.js','client.js']){const r=await fetch(root+'/vk-miniapp/'+asset,{signal:AbortSignal.timeout(3000)});if(!r.ok||!r.headers.get('content-type')?.includes('javascript'))throw fail('miniapp_asset_failed');await r.arrayBuffer();}
   }
  }catch(e){await writeFile(path,saved.oldText);await chmod(path,oldMode);spawnSync('systemctl',['restart','po-puti'],{stdio:'ignore'});throw e;}
  if(spawnSync('install',['-m','0644','/opt/po-puti/deploy/po-puti-health.service','/etc/systemd/system/po-puti-health.service'],{stdio:'ignore'}).status!==0||spawnSync('systemctl',['daemon-reload'],{stdio:'ignore'}).status!==0)throw fail('health_monitor_install_failed');
  if(miniOrigin){console.log('VK_MINIAPP_URL: '+miniOrigin+'/vk-miniapp/');console.log('VK_MINIAPP_OPEN_URL: https://vk.ru/app'+input.vkApplicationId);}
  else{console.log('VK_OAUTH_CALLBACK_URI: '+origin+VK_OAUTH_CALLBACK);console.log('VK_OAUTH_CONNECT_URL: '+origin+'/vk-connect');}
  if(connected&&rideId&&db.prepare("SELECT enabled FROM community_publication_settings WHERE platform='vk'").get()?.enabled){
   const before=db.prepare("SELECT post_id FROM community_publications WHERE platform='vk' AND ride_id=? AND target=?").get(rideId,'-'+groupId)?.post_id;
   const job=enqueueCommunityRide(lifecycle(db),rideId,origin,{platforms:['vk']}).find(p=>p.platform==='vk');let result;
   for(let n=0;n<120;n++){result=db.prepare('SELECT p.status,p.post_id,p.remote_url,p.verified_at,p.published_revision,r.revision FROM community_publications p JOIN community_ride_revisions r ON r.ride_id=p.ride_id WHERE p.id=?').get(job.id);if(['published','failed','uncertain','skipped'].includes(result.status))break;await new Promise(r=>setTimeout(r,500));}
   const verified=result.status==='published'&&!!result.verified_at&&result.published_revision===result.revision;
   console.log('VK_OAUTH_LIVE_RESULT',JSON.stringify({status:result.status,verified,publicUrl:result.remote_url||null,samePost:before?before===result.post_id:null}));
   if(!verified||before&&before!==result.post_id)throw fail('live_publication_sync_not_verified');
  }else console.log('VK_OAUTH_PREPARED: owner authorization and actual post verification are still required');
 }finally{db.close()}
}
main().catch(e=>{console.error('VK_OAUTH_PREPARATION_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'preparation_failed'));process.exitCode=1});
