// Owner-invoked repair: enable VK bot settings and retry only explicitly rejected dialog replies.
import {readFile,mkdir} from 'node:fs/promises';
import {DatabaseSync,backup} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readBotEnv,enableVkCommunityBot,safeBotSetupFailure} from './configure-bots.mjs';

export function retryVkKeyboardDialogs(db,{now=Date.now(),since=now-86400000}={}){
 db.exec('BEGIN IMMEDIATE');
 try{
  const rows=db.prepare("SELECT o.id FROM bot_outbox o JOIN bot_identities i ON i.id=o.identity_id WHERE i.platform='vk' AND i.active=1 AND o.kind='dialog' AND o.status='failed' AND o.last_error='api_912' AND o.created>=? ORDER BY o.id LIMIT 1000").all(since);
  for(const row of rows)db.prepare("UPDATE bot_outbox SET status='retry',attempts=0,next_attempt=?,last_error='' WHERE id=? AND status='failed' AND last_error='api_912'").run(now,row.id);
  db.exec('COMMIT');return rows.map(row=>row.id);
 }catch(error){db.exec('ROLLBACK');throw error}
}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw Error('Run configuration as VPS root');
 if(spawnSync('systemctl',['is-active','--quiet','po-puti'],{stdio:'ignore'}).status!==0)throw Error('Existing application must be running');
 const text=await readFile('/etc/po-puti/po-puti.env','utf8'),env=Object.fromEntries(['VK_BOT_TOKEN','VK_GROUP_ID','DATA_DIR'].map(name=>[name,readBotEnv(text,name)]));
 if(!env.DATA_DIR?.startsWith('/')||!/^\d{1,15}$/.test(env.VK_GROUP_ID))throw Error('Invalid VK community ID');
 const db=new DatabaseSync(join(env.DATA_DIR,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 try{
  if(db.prepare("SELECT enabled FROM bot_settings WHERE platform='vk'").get()?.enabled!==1)throw Error('VK channel must already be configured and enabled');
  const folder=join('/var/backups/po-puti','vk-messaging-'+randomUUID());await mkdir(folder,{recursive:true,mode:0o700});
  await backup(db,join(folder,'before-repair.sqlite'));const copy=new DatabaseSync(join(folder,'before-repair.sqlite'),{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Backup integrity failed')}finally{copy.close()}
  await enableVkCommunityBot(env);console.log('VK_BOT_CAPABILITIES_ENABLED: messages, keyboards and Start button');
  db.prepare('INSERT INTO admin_audit_log(id,actor_id,created_at,entity_type,entity_id,action,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(),null,Date.now(),'bot','vk','enable_community_bot','{}','{"messages":true,"keyboards":true,"startButton":true}','Owner repair after explicit VK API 912 rejection');
  await new Promise(resolve=>setTimeout(resolve,1500));
  const ids=retryVkKeyboardDialogs(db);console.log('VK_DIALOG_RETRY_REQUESTED: '+(ids.length>0));
  let delivered=!ids.length;
  for(let n=0;n<30&&!delivered;n++){
   await new Promise(resolve=>setTimeout(resolve,500));
   const states=ids.map(id=>db.prepare('SELECT status,last_error FROM bot_outbox WHERE id=?').get(id));
   delivered=states.every(row=>row?.status==='sent');
   if(states.some(row=>['failed','cancelled','uncertain'].includes(row?.status))){const codes=[...new Set(states.map(row=>/^api_\d+$/.test(row?.last_error||'')?row.last_error:'').filter(Boolean))];console.log('VK_DIALOG_RETRY_FAILED',JSON.stringify({codes}));break;}
  }
  if(!delivered)throw Error('VK dialog retry did not complete');
  console.log('VK_DIALOG_DELIVERY_OK: previously rejected dialog replies delivered');
  const health=spawnSync(process.execPath,['/opt/po-puti/deploy/bots-healthcheck.mjs'],{encoding:'utf8',timeout:10000,env:{...process.env,DATA_DIR:env.DATA_DIR}});
  if(health.status!==0)throw Error('Bot worker health failed');console.log('VK_REPAIR_HEALTH_OK');
 }finally{db.close()}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error('VK_REPAIR_FAILED: '+safeBotSetupFailure(error));process.exitCode=1;});
