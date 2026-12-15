// Receives credentials through stdin, never command-line arguments. Run only on the existing VPS.
import {readFile,writeFile,mkdir,lstat,rename,chown,chmod,rm} from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {botConfiguration} from '../server/bots-transport.mjs';

export function readBotEnv(text,name) {
 const line=text.split('\n').filter(l=>l.startsWith(name+'=')).at(-1);if(!line)return '';
 const value=line.slice(name.length+1).trim();return /^"[^"]*"$/.test(value)||/^'[^']*'$/.test(value)?value.slice(1,-1):value;
}
async function provider(method,payload,{fetcher=fetch,telegramToken}={}) {
 const telegram=method.startsWith('telegram/');
 const url=telegram?'https://api.telegram.org/bot'+telegramToken+'/'+method.slice(9):'https://api.vk.com/method/'+method;
 let result;try{
  const res=await fetcher(url,{method:'POST',headers:{'content-type':telegram?'application/json':'application/x-www-form-urlencoded'},body:telegram?JSON.stringify(payload):new URLSearchParams(Object.entries({v:'5.199',...payload}).map(([k,v])=>[k,String(v)])),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res.ok)throw Error();result=await res.json();
 }catch{throw Error('Provider request failed ('+(telegram?'telegram':method)+'); credentials redacted');}
 if(telegram?!result.ok:!!result.error)throw Error('Provider rejected '+(telegram?method.slice(9):method)+'; credentials redacted');
 return telegram?result.result:result.response;
}
export async function prepareBotCredentials(input,{fetcher=fetch}={}) {
 const values={};
 if(input.telegramToken){
  if(!/^\d+:[\w-]{25,}$/.test(input.telegramToken))throw Error('Invalid Telegram token format');
  const me=await provider('telegram/getMe',{}, {fetcher,telegramToken:input.telegramToken});
  if(!me.is_bot||!me.username||!/^[A-Za-z0-9_]{5,32}$/.test(me.username))throw Error('Telegram token does not identify a bot');
  values.TELEGRAM_BOT_TOKEN=input.telegramToken;values.TELEGRAM_BOT_USERNAME=me.username;values.TELEGRAM_WEBHOOK_SECRET=randomBytes(32).toString('hex');
 }
 if(input.vkToken){
  if(!/^[A-Za-z0-9._-]{20,4096}$/.test(input.vkToken)||!/^\d{1,15}$/.test(String(input.vkGroupId))||Number(input.vkGroupId)<=0)throw Error('Invalid VK token or community ID');
  const response=await provider('groups.getCallbackConfirmationCode',{access_token:input.vkToken,group_id:input.vkGroupId},{fetcher});
  if(!/^[A-Za-z0-9_-]{1,256}$/.test(response?.code||''))throw Error('VK confirmation code missing');
  values.VK_BOT_TOKEN=input.vkToken;values.VK_GROUP_ID=String(input.vkGroupId);values.VK_CALLBACK_SECRET=randomBytes(24).toString('hex');values.VK_CONFIRMATION_CODE=response.code;
 }
 if(!Object.keys(values).length)throw Error('Supply at least one bot credential');
 return values;
}
export async function writeBotEnv(path,values,backupDir) {
 const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&7))throw Error('Existing env must be a private regular file');
 const text=await readFile(path,'utf8'),origin=readBotEnv(text,'PUBLIC_ORIGIN');
 if(!origin.startsWith('https://')||new URL(origin).origin!==origin)throw Error('Existing PUBLIC_ORIGIN must be an HTTPS origin');
 for(const [name,value] of Object.entries(values))if(!/^(?:TELEGRAM_(?:BOT_TOKEN|BOT_USERNAME|WEBHOOK_SECRET)|VK_(?:BOT_TOKEN|GROUP_ID|CALLBACK_SECRET|CONFIRMATION_CODE))$/.test(name)||!/^[A-Za-z0-9:._-]+$/.test(value))throw Error('Invalid bot configuration field');
 await mkdir(backupDir,{recursive:true,mode:0o700});
 const saved=join(backupDir,'bots-env-before-'+randomUUID());await writeFile(saved,text,{flag:'wx',mode:0o600});
 const keys=new Set(Object.keys(values)),lines=text.split('\n').filter(line=>!keys.has(line.split('=')[0]));
 const updated=lines.join('\n').replace(/\n*$/,'\n')+Object.entries(values).map(([k,v])=>k+'='+v+'\n').join('');
 const temp=path+'.bots-'+randomUUID();
 try{await writeFile(temp,updated,{flag:'wx',mode:stat.mode&0o777});await chown(temp,stat.uid,stat.gid);await chmod(temp,stat.mode&0o777);await rename(temp,path);}finally{await rm(temp,{force:true});}
 return {origin,saved,oldText:text,env:{PUBLIC_ORIGIN:origin,...values}};
}
export async function registerBotProviders(env,{fetcher=fetch}={}) {
 const configured=botConfiguration(env),done=[];
 if(configured.telegram){
  const url=env.PUBLIC_ORIGIN+'/api/bots/webhook/telegram';
  await provider('telegram/setWebhook',{url,secret_token:env.TELEGRAM_WEBHOOK_SECRET,allowed_updates:['message','callback_query'],max_connections:4,drop_pending_updates:false},{fetcher,telegramToken:env.TELEGRAM_BOT_TOKEN});
  const info=await provider('telegram/getWebhookInfo',{}, {fetcher,telegramToken:env.TELEGRAM_BOT_TOKEN});if(info.url!==url)throw Error('Telegram webhook verification failed');
  done.push('telegram');
 }
 if(configured.vk){
  const common={access_token:env.VK_BOT_TOKEN,group_id:env.VK_GROUP_ID},url=env.PUBLIC_ORIGIN+'/api/bots/webhook/vk';
  const servers=await provider('groups.getCallbackServers',common,{fetcher});
  const old=servers?.items?.find(s=>s.url===url||s.title==='PoPuti');
  const result=await provider(old?'groups.editCallbackServer':'groups.addCallbackServer',{...common,...(old?{server_id:old.id}:{}),url,title:'PoPuti',secret_key:env.VK_CALLBACK_SECRET},{fetcher});
  const serverId=old?.id||result?.server_id;if(!serverId)throw Error('VK callback server ID missing');
  await provider('groups.setCallbackSettings',{...common,server_id:serverId,api_version:'5.199',message_new:1},{fetcher});
  const settings=await provider('groups.getCallbackSettings',{...common,server_id:serverId},{fetcher});if(!settings?.events?.message_new)throw Error('VK message_new subscription missing');
  done.push('vk');
 }
 return done;
}
export function enableBotChannels(db,channels){
 db.exec('BEGIN IMMEDIATE');try{
  for(const platform of channels){
   db.prepare('UPDATE bot_settings SET enabled=1 WHERE platform=?').run(platform);
   db.prepare('INSERT INTO admin_audit_log(id,actor_id,created_at,entity_type,entity_id,action,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(),null,Date.now(),'bot',platform,'configure_provider','{}','{"configured":true}','Owner configured provider through protected production workflow');
  }
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw Error('Run configuration as VPS root');
 let input='';for await(const chunk of process.stdin){input+=chunk;if(input.length>20000)throw Error('Input too large');}
 const data=JSON.parse(input),envPath='/etc/po-puti/po-puti.env',text=await readFile(envPath,'utf8');
 const dataDir=readBotEnv(text,'DATA_DIR');if(!dataDir||!dataDir.startsWith('/'))throw Error('Existing DATA_DIR missing');
 if(spawnSync('systemctl',['is-active','--quiet','po-puti'],{stdio:'ignore'}).status!==0)throw Error('Existing application must be running');
 const db=new DatabaseSync(join(dataDir,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 try{
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='bots_schema'").get())throw Error('Deploy verified bot release before configuring providers');
  const values=await prepareBotCredentials(data),backupDir='/var/backups/po-puti/bots-config-'+randomUUID();
  await mkdir(backupDir,{recursive:true,mode:0o700});await backup(db,join(backupDir,'before-config.sqlite'));const copy=new DatabaseSync(join(backupDir,'before-config.sqlite'),{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Backup integrity failed');}finally{copy.close();}
  const affected=[...(values.TELEGRAM_BOT_TOKEN?['telegram']:[]),...(values.VK_BOT_TOKEN?['vk']:[])];
  for(const p of affected)db.prepare('UPDATE bot_settings SET enabled=0 WHERE platform=?').run(p);
  const installed=await writeBotEnv(envPath,values,backupDir);
  const restart=()=>{const r=spawnSync('systemctl',['restart','po-puti'],{stdio:'ignore'});if(r.status!==0)throw Error('Application restart failed');};
  try{restart();}catch{
   await writeFile(envPath,installed.oldText,{mode:0o640});await chmod(envPath,0o640);restart();throw Error('Configuration rolled back after restart failure');
  }
  const host=readBotEnv(text,'HOST')||'127.0.0.1',port=readBotEnv(text,'PORT')||'8080';
  let healthy=false;for(let n=0;n<20;n++){try{const r=await fetch('http://'+host+':'+port+'/api/health',{signal:AbortSignal.timeout(2000)});if(r.ok&&(await r.json()).ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
  if(!healthy)throw Error('Application health failed; channels remain disabled');
  const enabled=await registerBotProviders(installed.env);
  const unit=spawnSync('install',['-m','0644','/opt/po-puti/deploy/po-puti-health.service','/etc/systemd/system/po-puti-health.service'],{stdio:'ignore'});if(unit.status!==0)throw Error('Health unit installation failed');if(spawnSync('systemctl',['daemon-reload'],{stdio:'ignore'}).status!==0)throw Error('Health unit reload failed');
  enableBotChannels(db,enabled);
  console.log('BOT_SETUP_OK: '+enabled.join(', ')+'. Tokens saved privately; provider callbacks configured. Start each bot from your own account.');
 }finally{db.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('BOT_SETUP_FAILED: channels remain disabled; inspect protected VPS configuration and provider permissions. No credential values are logged.');process.exitCode=1;});
