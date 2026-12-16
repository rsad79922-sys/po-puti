// Existing service, code and credentials stay in place. Adds a bounded observer
// through a temporary Node preload and removes it automatically after one hour.
import {readFile,writeFile,mkdir,lstat,rm,chmod} from 'node:fs/promises';
import {parseEnv} from 'node:util';import {spawnSync} from 'node:child_process';
const file='/usr/local/lib/po-puti-vk-auth-trace.mjs',folder='/etc/systemd/system/po-puti.service.d',drop=folder+'/vk-auth-trace.conf',control='/var/lib/po-puti-bots-setup/vk-auth-trace-control.mjs',marker='# Temporary Po Puti VK auth observer\n';
const fail=code=>Object.assign(Error('Trace control failed; private output redacted'),{code});
const run=(c,a)=>spawnSync(c,a,{encoding:'utf8',timeout:30000,maxBuffer:1000000});
function checked(c,a,code){const r=run(c,a);if(r.status!==0)throw fail(code);return r.stdout;}
async function exists(path){try{return await lstat(path)}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('root_required');const mode=process.argv[2];if(!['install','cleanup'].includes(mode))throw fail('operation_invalid');
 const env=parseEnv(await readFile('/etc/po-puti/po-puti.env','utf8'));if(env.PUBLIC_ORIGIN!=='https://vputipoputka.ru'||env.DATA_DIR!=='/var/lib/po-puti')throw fail('unexpected_application');
 async function health(expected){for(let n=0;n<40;n++){try{const r=await fetch('http://127.0.0.1:'+(env.PORT||8080)+'/api/health',{signal:AbortSignal.timeout(2000)}),d=await r.json();if(r.ok&&d.ok&&/^[a-f0-9]{40}$/.test(d.release||'')&&(!expected||expected===d.release))return d.release;}catch{}await new Promise(r=>setTimeout(r,250));}throw fail('application_health_failed');}
 const release=await health();
 if(mode==='cleanup'){
  const s=await exists(drop);if(!s){console.log('VK_AUTH_TRACE_REMOVED: already absent');return;}
  if(!s.isFile()||s.isSymbolicLink())throw fail('trace_file_unsafe');const previous=await readFile(drop,'utf8'),source=await readFile(file,'utf8');
  if(!previous.startsWith(marker)||!source.startsWith('// Temporary Po Puti auth observer;'))throw fail('unrecognized_trace_file');
  try{await rm(drop);checked('systemctl',['daemon-reload'],'reload_failed');checked('systemctl',['restart','po-puti'],'restart_failed');await health(release);await rm(file,{force:true});run('systemctl',['stop','po-puti-vk-auth-trace-cleanup.timer']);console.log('VK_AUTH_TRACE_REMOVED',JSON.stringify({applicationHealthy:true,release}));}
  catch(e){await writeFile(drop,previous,{mode:0o644});run('systemctl',['daemon-reload']);run('systemctl',['restart','po-puti']);throw e;}
  return;
 }
 if(env.NODE_OPTIONS||/(?:^|\s|["'])NODE_OPTIONS=/.test(checked('systemctl',['show','po-puti','-p','Environment','--value'],'environment_inspection_failed')))throw fail('existing_node_options_preserved');
 if(await exists(drop)||await exists(file))throw fail('trace_already_present');
 const source=await readFile(new URL('./vk-auth-trace.mjs',import.meta.url),'utf8'),self=await readFile(new URL(import.meta.url),'utf8'),until=Date.now()+3600000;
 let installed=false;
 try{
  await mkdir(folder,{recursive:true,mode:0o755});await writeFile(file,source,{mode:0o644,flag:'wx'});await chmod(file,0o644);
  checked('runuser',['-u','poputi','--','/usr/bin/node','--check',file],'observer_not_readable');
  await writeFile(drop,marker+'[Service]\nEnvironment="NODE_OPTIONS=--import='+file+'"\nEnvironment="POPUTI_VK_AUTH_TRACE_UNTIL='+until+'"\n',{mode:0o644,flag:'wx'});installed=true;
  await writeFile(control,self,{mode:0o600});checked('systemctl',['daemon-reload'],'reload_failed');checked('systemctl',['restart','po-puti'],'restart_failed');await health(release);
  const pid=checked('systemctl',['show','po-puti','-p','MainPID','--value'],'process_inspection_failed').trim();if(!/^\d+$/.test(pid)||Number(pid)<2)throw fail('process_inspection_failed');
  const fields=(await readFile('/proc/'+pid+'/environ','utf8')).split('\0');if(!fields.includes('NODE_OPTIONS=--import='+file)||!fields.includes('POPUTI_VK_AUTH_TRACE_UNTIL='+until))throw fail('observer_not_loaded');
  checked('systemd-run',['--quiet','--collect','--unit=po-puti-vk-auth-trace-cleanup','--on-active=60m','--timer-property=AccuracySec=1s','/usr/bin/node',control,'cleanup'],'cleanup_schedule_failed');
  console.log('VK_AUTH_TRACE_READY',JSON.stringify({until:new Date(until).toISOString(),applicationHealthy:true,release,automaticCleanup:true}));
 }catch(e){const log=run('journalctl',['-u','po-puti','-n','60','--no-pager','-o','cat']).stdout||'';console.log('VK_AUTH_TRACE_STARTUP',JSON.stringify({moduleUnavailable:/ERR_MODULE_NOT_FOUND|EACCES|Cannot find module/.test(log),nodeOptionsInvalid:/not allowed in NODE_OPTIONS|bad option/.test(log)}));if(installed){await rm(drop,{force:true});run('systemctl',['daemon-reload']);run('systemctl',['restart','po-puti']);}await rm(file,{force:true});throw e;}
}
main().catch(e=>{console.error('VK_AUTH_TRACE_CONTROL_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'control_failed'));process.exitCode=1});
