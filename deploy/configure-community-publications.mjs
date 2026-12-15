import {readFile,mkdir,writeFile,chmod,lstat} from 'node:fs/promises';
import {DatabaseSync,backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {normalizeVkGroupId,readBotEnv,writeBotEnv} from './configure-bots.mjs';
import {communityPublicationTransport} from '../server/community-publications-transport.mjs';
import {enqueueCommunityRide,publicationRideId} from '../server/community-publications.mjs';
import {lifecycle} from '../server/lifecycle.mjs';

const fail=code=>Object.assign(Error('Publication configuration failed; credentials redacted'),{publicationCode:code});
export const safePublicationSetupFailure=error=>/^[a-z][a-z0-9_]{0,80}$/.test(error?.publicationCode||'')?error.publicationCode:'publication_configuration_failed';
export function telegramPublicationTarget(value){
 const text=String(value||'').trim();if(/^-[1-9]\d{0,19}$/.test(text)||/^@[A-Za-z0-9_]{5,32}$/.test(text))return text;
 try{const u=new URL(/^https?:\/\//i.test(text)?text:'https://'+text);if(!['t.me','telegram.me'].includes(u.hostname)||u.username||u.password||u.port)return '';const m=u.pathname.match(/^\/([A-Za-z0-9_]{5,32})(?:\/\d+)?\/?$/);return m?'@'+m[1]:'';}catch{return ''}
}
export function vkWallUserToken(value){
 const raw=String(value||'').trim();if(/^[A-Za-z0-9._+/=-]{20,4096}$/.test(raw))return raw;
 try{const u=new URL(raw);if(u.protocol!=='https:'||!['oauth.vk.com','oauth.vk.ru'].includes(u.hostname)||u.pathname!=='/blank.html'||u.username||u.password||u.port)return '';const token=new URLSearchParams(u.hash.slice(1)).get('access_token')||'';return /^[A-Za-z0-9._+/=-]{20,4096}$/.test(token)?token:'';}catch{return ''}
}
export async function prepareCommunityPublicationCredentials(platform,input,{fetcher=fetch}={}){
 const wallToken=vkWallUserToken(input.vkWallToken),env={TELEGRAM_BOT_TOKEN:input.telegramToken,VK_WALL_TOKEN:wallToken},transport=communityPublicationTransport({env,fetcher});
 async function inspect(method,body={}){const result=await transport.inspect(platform,method,body);if(!result.ok)throw fail(platform+'_'+result.code);return result.value;}
 if(platform==='telegram'){
  if(!/^\d+:[\w-]{25,}$/.test(input.telegramToken||''))throw fail('telegram_token_missing_or_invalid');
  const target=telegramPublicationTarget(input.telegramTarget);if(!target)throw fail('telegram_community_target_required');
  const me=await inspect('getMe');if(!me?.is_bot||!Number.isSafeInteger(me.id)||!/^[A-Za-z0-9_]{5,32}$/.test(me.username||''))throw fail('telegram_bot_identity_invalid');
  const chat=await inspect('getChat',{chat_id:target});if(!['channel','supergroup','group'].includes(chat?.type)||!/^-[1-9]\d+$/.test(String(chat.id)))throw fail('telegram_target_must_be_channel_or_group');
  const member=await inspect('getChatMember',{chat_id:String(chat.id),user_id:me.id});
  if(!['creator','administrator'].includes(member?.status)||chat.type==='channel'&&member.status!=='creator'&&(!member.can_post_messages||!member.can_edit_messages))throw fail('telegram_post_and_edit_admin_rights_required');
  return {platform,target:String(chat.id),publicUrl:/^[A-Za-z0-9_]{5,32}$/.test(chat.username||'')?'https://t.me/'+chat.username:'',values:{TELEGRAM_BOT_TOKEN:input.telegramToken,TELEGRAM_BOT_USERNAME:me.username,TELEGRAM_PUBLICATION_CHAT_ID:String(chat.id)}};
 }
 if(platform==='vk'){
  if(!wallToken)throw fail('vk_wall_user_token_required');
  const groupId=normalizeVkGroupId(input.vkGroupId);if(!groupId)throw fail('vk_publication_group_required');
  let users;try{users=await inspect('users.get')}catch(error){if(error.publicationCode==='vk_api_27')throw fail('vk_wall_requires_user_authorization');throw error;}
  if(!Array.isArray(users)||!users[0]?.id)throw fail('vk_wall_user_identity_invalid');
  const permissions=await inspect('account.getAppPermissions');if(!Number.isSafeInteger(permissions)||(permissions&8192)!==8192)throw fail('vk_wall_scope_required');
  const response=await inspect('groups.getById',{group_id:groupId,fields:'can_post'}),groups=Array.isArray(response)?response:response?.groups||[],group=groups.find(g=>String(g.id)===groupId);
  if(!group||!group.is_admin)throw fail('vk_community_admin_rights_required');
  await inspect('wall.get',{owner_id:'-'+groupId,filter:'owner',count:1});
  return {platform,target:'-'+groupId,publicUrl:'https://vk.com/club'+groupId,values:{VK_WALL_TOKEN:wallToken,VK_PUBLICATION_GROUP_ID:groupId}};
 }
 throw fail('unknown_publication_platform');
}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('vps_root_required');
 let raw='';for await(const chunk of process.stdin){raw+=chunk;if(raw.length>20000)throw fail('input_too_large');}const input=JSON.parse(raw);
 const platforms=input.channels==='both'?['telegram','vk']:[input.channels];if(platforms.some(p=>!['telegram','vk'].includes(p)))throw fail('unknown_publication_platform');
 const envPath='/etc/po-puti/po-puti.env',text=await readFile(envPath,'utf8'),origin=readBotEnv(text,'PUBLIC_ORIGIN'),dataDir=readBotEnv(text,'DATA_DIR');
 if(!origin.startsWith('https://')||new URL(origin).origin!==origin||!dataDir.startsWith('/'))throw fail('existing_application_configuration_invalid');
 const prepared=[],errors=[];
 for(const platform of platforms)try{const result=await prepareCommunityPublicationCredentials(platform,input);const existingToken=readBotEnv(text,'TELEGRAM_BOT_TOKEN');if(platform==='telegram'&&existingToken&&existingToken!==result.values.TELEGRAM_BOT_TOKEN)throw fail('configure_telegram_bot_token_rotation_first');prepared.push(result);console.log('COMMUNITY_PREFLIGHT_OK: '+platform);}catch(error){const code=safePublicationSetupFailure(error);errors.push({platform,code});console.error('COMMUNITY_PREFLIGHT_FAILED: '+platform+' '+code);}
 if(process.argv.includes('--check')){if(errors.length)process.exitCode=1;return;}
 if(!prepared.length)throw fail('no_publication_provider_ready');
 if(spawnSync('systemctl',['is-active','--quiet','po-puti'],{stdio:'ignore'}).status!==0)throw fail('application_not_running');
 const db=new DatabaseSync(join(dataDir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 try{
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='community_publications_schema'").get())throw fail('deploy_community_publication_module_first');
  const rideId=input.rideReference?publicationRideId(input.rideReference,origin):'';
  if(input.rideReference&&(!rideId||!db.prepare('SELECT id FROM rides WHERE id=?').get(rideId)))throw fail('real_ride_reference_invalid');
  const folder=join('/var/backups/po-puti','community-publications-'+randomUUID());await mkdir(folder,{recursive:true,mode:0o700});
  await backup(db,join(folder,'before-config.sqlite'));const copy=new DatabaseSync(join(folder,'before-config.sqlite'),{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw fail('backup_integrity_failed')}finally{copy.close()}
  const oldMode=(await lstat(envPath)).mode&0o777,oldSettings=prepared.map(p=>db.prepare('SELECT * FROM community_publication_settings WHERE platform=?').get(p.platform));
  for(const p of prepared)db.prepare('UPDATE community_publication_settings SET enabled=0 WHERE platform=?').run(p.platform);
  const installed=await writeBotEnv(envPath,Object.assign({},...prepared.map(p=>p.values)),folder);
  try{
   if(spawnSync('systemctl',['restart','po-puti'],{stdio:'ignore'}).status!==0)throw fail('application_restart_failed');
   let healthy=false;for(let n=0;n<20;n++){try{const r=await fetch('http://127.0.0.1:'+(readBotEnv(text,'PORT')||8080)+'/api/health',{signal:AbortSignal.timeout(2000)});if(r.ok&&(await r.json()).ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
   if(!healthy)throw fail('application_health_failed');
  }catch(error){await writeFile(envPath,installed.oldText);await chmod(envPath,oldMode);spawnSync('systemctl',['restart','po-puti'],{stdio:'ignore'});for(const s of oldSettings)db.prepare('UPDATE community_publication_settings SET enabled=? WHERE platform=?').run(s.enabled,s.platform);throw error;}
  db.exec('BEGIN IMMEDIATE');try{
   for(const p of prepared){
    db.prepare('UPDATE community_publication_settings SET enabled_at=CASE WHEN target=? AND enabled_at>0 THEN enabled_at ELSE ? END,enabled=1,target=?,public_url=? WHERE platform=?').run(p.target,Date.now(),p.target,p.publicUrl,p.platform);
    db.prepare('INSERT INTO admin_audit_log(id,actor_id,created_at,entity_type,entity_id,action,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(),null,Date.now(),'community_publication',p.platform,'configure','{}',JSON.stringify({target:p.target,enabled:true}),'Owner configured community publishing through protected workflow');
   }db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  if(spawnSync('install',['-m','0644','/opt/po-puti/deploy/po-puti-health.service','/etc/systemd/system/po-puti-health.service'],{stdio:'ignore'}).status!==0||spawnSync('systemctl',['daemon-reload'],{stdio:'ignore'}).status!==0)throw fail('health_monitor_install_failed');
  if(rideId){
   const items=enqueueCommunityRide(lifecycle(db),rideId,origin,{platforms:prepared.map(p=>p.platform)}).filter(p=>prepared.some(s=>s.platform===p.platform));
   let rows=[];for(let n=0;n<120;n++){
    rows=items.map(p=>db.prepare('SELECT p.platform,p.status,p.remote_url,p.verified_at,p.last_error,p.published_revision,r.revision FROM community_publications p JOIN community_ride_revisions r ON r.ride_id=p.ride_id WHERE p.id=?').get(p.id));
    if(rows.every(r=>['published','withdrawn','skipped','failed','uncertain'].includes(r.status)))break;
    await new Promise(r=>setTimeout(r,500));
   }
   for(const row of rows)console.log('COMMUNITY_LIVE_RESULT',JSON.stringify({platform:row.platform,status:row.status,verified:!!row.verified_at,publicUrl:row.remote_url||null,error:row.last_error}));
   if(rows.some(r=>r.status!=='published'||!r.verified_at||r.published_revision!==r.revision))errors.push({code:'live_publication_not_verified'});
  }else console.log('COMMUNITY_FUTURE_PUBLISHING_ENABLED: no existing ride selected; live post appearance not yet verified');
  console.log('COMMUNITY_SETUP_DONE: '+prepared.map(p=>p.platform).join(', '));if(errors.length)process.exitCode=1;
 }finally{db.close()}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error('COMMUNITY_SETUP_FAILED: '+safePublicationSetupFailure(error));process.exitCode=1;});
