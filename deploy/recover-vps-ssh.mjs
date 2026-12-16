// Existing VPS maintenance only: checked private backup, then an optional
// persistent SSH listener identical to the owner's temporary recovery daemon.
import {readFile,mkdir,copyFile,chmod,lstat,writeFile,rename,rm,realpath,statfs} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {DatabaseSync,backup} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
const service='po-puti-ssh-2233.service',unitPath='/etc/systemd/system/'+service;
const unit=[
 '[Unit]','Description=Po Puti administrative SSH on port 2233','After=network.target','',
 '[Service]','Type=simple','RuntimeDirectory=sshd','RuntimeDirectoryMode=0755','RuntimeDirectoryPreserve=yes',
 'ExecStartPre=/usr/sbin/sshd -t',
 'ExecStart=/usr/sbin/sshd -D -e -p 2233 -o PidFile=/run/po-puti-sshd-2233.pid -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no',
 'Restart=on-failure','RestartSec=3','KillMode=process','',
 '[Install]','WantedBy=multi-user.target',''
].join('\n');
const fail=code=>Object.assign(Error('VPS recovery failed; private output withheld'),{code});
function run(command,args,timeout=15000){return spawnSync(command,args,{encoding:'utf8',timeout,maxBuffer:2000000});}
function checked(command,args,code){const r=run(command,args);if(r.status!==0)throw fail(code);return r.stdout;}
function listener(){return checked('ss',['-H','-ltnp','( sport = :2233 )'],'listener_inspection_failed');}
function active(){return run('systemctl',['is-active','--quiet',service]).status===0;}
async function privateCopy(from,to){const s=await lstat(from);if(!s.isFile()||s.isSymbolicLink())throw fail('backup_source_invalid');await copyFile(from,to);await chmod(to,0o600);}
async function applicationHealth(port){const response=await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(5000)}),data=await response.json();if(!response.ok||data.ok!==true||!/^[a-f0-9]{40}$/.test(data.release||''))throw fail('application_unhealthy');return data.release;}
async function main(){
 process.umask(0o077);
 if(process.getuid?.()!==0)throw fail('root_required');
 const operation=process.argv[2];if(!['backup','persist-ssh'].includes(operation))throw fail('operation_invalid');
 const envPath='/etc/po-puti/po-puti.env',env=parseEnv(await readFile(envPath,'utf8'));
 if(env.PUBLIC_ORIGIN!=='https://vputipoputka.ru'||env.DATA_DIR!=='/var/lib/po-puti')throw fail('unexpected_application');
 const port=Number(env.PORT||8080),beforeRelease=await applicationHealth(port);
 const space=await statfs('/var/backups/po-puti'),databaseSize=(await lstat(join(env.DATA_DIR,'po-puti.sqlite'))).size;
 let walSize=0;try{walSize=(await lstat(join(env.DATA_DIR,'po-puti.sqlite-wal'))).size;}catch(e){if(e.code!=='ENOENT')throw e;}
 if(space.bavail*space.bsize<databaseSize+walSize+256*1024*1024)throw fail('backup_disk_space_insufficient');
 const directory=join('/var/backups/po-puti','access-recovery-'+randomUUID());
 await mkdir(directory,{mode:0o700});await chmod(directory,0o700);
 const db=new DatabaseSync(join(env.DATA_DIR,'po-puti.sqlite'),{readOnly:true});
 try{db.exec('PRAGMA busy_timeout=5000');await backup(db,join(directory,'po-puti.sqlite'));}finally{db.close();}
 await chmod(join(directory,'po-puti.sqlite'),0o600);
 const restored=new DatabaseSync(join(directory,'po-puti.sqlite'),{readOnly:true});
 try{if(restored.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw fail('backup_integrity_failed');}finally{restored.close();}
 await privateCopy(envPath,join(directory,'po-puti.env'));
 await privateCopy('/etc/ssh/sshd_config',join(directory,'sshd_config'));
 checked('tar',['-C','/etc','-czf',join(directory,'nginx-before.tar.gz'),'nginx'],'nginx_backup_failed');
 await chmod(join(directory,'nginx-before.tar.gz'),0o600);
 console.log('VPS_BACKUP_OK',JSON.stringify({directory,integrity:true,release:beforeRelease}));
 if(operation==='backup')return;
 let previousUnit=null;
 try{const s=await lstat(unitPath);if(!s.isFile()||s.isSymbolicLink())throw fail('service_file_unsafe');previousUnit=await readFile(unitPath,'utf8');if(previousUnit!==unit)throw fail('unrecognized_recovery_service');await privateCopy(unitPath,join(directory,'ssh-service-before'));}catch(e){if(e.code!=='ENOENT')throw e;}
 if(previousUnit&&active()&&listener()){console.log('VPS_SSH_PERSISTENT_OK',JSON.stringify({port:2233,alreadyActive:true}));return;}
 if(active())throw fail('unexpected_active_recovery_service');
 const pid=Number((await readFile('/run/sshd-2233.pid','utf8')).trim());
 if(!Number.isSafeInteger(pid)||pid<2||await realpath('/proc/'+pid+'/exe')!=='/usr/sbin/sshd')throw fail('temporary_process_identity_invalid');
 const args=(await readFile('/proc/'+pid+'/cmdline','utf8')).split('\0').filter(Boolean);
 const command=args.join(' ');
 const hasPort=/(?:^|\s)-p\s*2233(?:\s|$)/.test(command);
 const hasPid=/(?:^|\s)(?:-o)?PidFile=\/run\/sshd-2233\.pid(?:\s|$)/.test(command);
 if(!hasPort||!hasPid||!listener().includes('pid='+pid+','))throw fail('temporary_process_identity_invalid');
 const stage=join(directory,service);await writeFile(stage,unit,{mode:0o600,flag:'wx'});
 checked('systemd-analyze',['verify',stage],'service_validation_failed');
 checked('/usr/sbin/sshd',['-t'],'sshd_configuration_invalid');
 const wasEnabled=run('systemctl',['is-enabled','--quiet',service]).status===0;
 let installed=false,stoppedTemporary=false;
 try{
  await writeFile(unitPath+'.poputi-new',unit,{mode:0o644,flag:'wx'});await rename(unitPath+'.poputi-new',unitPath);installed=true;
  checked('systemctl',['daemon-reload'],'daemon_reload_failed');
  checked('systemctl',['enable',service],'service_enable_failed');
  process.kill(pid,'SIGTERM');stoppedTemporary=true;
  for(let n=0;n<30&&listener();n++)await new Promise(r=>setTimeout(r,100));
  checked('systemctl',['start',service],'service_start_failed');
  let ready=false;for(let n=0;n<60;n++){if(active()&&listener()){ready=true;break;}await new Promise(r=>setTimeout(r,100));}
  if(!ready){const state=run('systemctl',['show',service,'-p','ActiveState','-p','SubState','-p','ExecMainStatus']).stdout||'';console.log('VPS_SSH_SERVICE_STATE',JSON.stringify({state:state.slice(0,400)}));throw fail('persistent_listener_missing');}
  if(await applicationHealth(port)!==beforeRelease)throw fail('application_release_changed');
  console.log('VPS_SSH_PERSISTENT_OK',JSON.stringify({port:2233,active:true,enabled:run('systemctl',['is-enabled','--quiet',service]).status===0,applicationHealthy:true}));
 }catch(e){
  if(installed){run('systemctl',['stop',service]);if(!wasEnabled)run('systemctl',['disable',service]);if(previousUnit!==null)await writeFile(unitPath,previousUnit,{mode:0o644});else await rm(unitPath,{force:true});run('systemctl',['daemon-reload']);}
  if(stoppedTemporary&&!listener()){const r=run('/usr/sbin/sshd',['-p','2233','-o','PidFile=/run/sshd-2233.pid','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no']);console.log('VPS_SSH_RECOVERY_ROLLBACK',JSON.stringify({temporaryRestored:r.status===0&&!!listener()}));}
  throw e;
 }
}
main().catch(e=>{console.error('VPS_RECOVERY_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'recovery_failed'));process.exitCode=1;});
