// Existing VPS only. Free consumer registration, loopback SOCKS proxy mode,
// no paid license commands, no bot token, no global proxy or default-route edits.
import {readFile,mkdir,lstat,writeFile,chmod,rm,realpath} from 'node:fs/promises';
import {parseEnv} from 'node:util';import {spawnSync} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
const version='2026.9.3927.0',fingerprint='C068A2B5771775193CBE1F2F6E2DD2174FA1C3BA';
const key='/usr/share/keyrings/po-puti-cloudflare-client.gpg',source='/etc/apt/sources.list.d/po-puti-cloudflare-client.list',dropDir='/etc/systemd/system/warp-svc.service.d',drop=dropDir+'/po-puti-proxy.conf';
const cli='/usr/bin/warp-cli',proxy='socks5h://127.0.0.1:40000',marker='# Po Puti Telegram-only local proxy\n';
const fail=code=>Object.assign(Error('Telegram network preparation failed; private output withheld'),{code});
const run=(c,a,timeout=20000,env)=>spawnSync(c,a,{encoding:'utf8',timeout,maxBuffer:3000000,...(env?{env:{...process.env,...env}}:{})});
function checked(c,a,code,timeout,env){const r=run(c,a,timeout,env);if(r.status!==0)throw fail(code);return r.stdout;}
async function exists(p){try{return await lstat(p)}catch(e){if(e.code==='ENOENT')return null;throw e;}}
const hash=t=>createHash('sha256').update(t).digest('hex');
async function appHealth(){const r=await fetch('http://127.0.0.1:8080/api/health',{signal:AbortSignal.timeout(4000)}),d=await r.json(),other=await fetch('http://127.0.0.1:3400/',{signal:AbortSignal.timeout(4000)});await other.body?.cancel();if(!r.ok||!d.ok||!other.ok||!/^[a-f0-9]{40}$/.test(d.release||''))throw fail('existing_applications_unhealthy');return d.release;}
function testProxy(endpoint){const args=['--noproxy',endpoint?'':'*',...(endpoint?['--proxy',endpoint]:[]),'--silent','--show-error','--connect-timeout','3','--max-time','5','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'];const r=run('curl',args,7000);return {ok:r.status===0&&[200,302].includes(Number(r.stdout)),exit:r.status,http:Number(r.stdout)||0};}
function defaultRoute(){return hash(checked('ip',['-j','route','show','default'],'route_inspection_failed')+checked('ip',['-j','rule'],'route_inspection_failed')+checked('ip',['-j','-6','rule'],'route_inspection_failed'));}
async function dnsState(){let resolved='';const r=run('resolvectl',['dns'],3000);if(r.status===0)resolved=r.stdout;return hash((await readFile('/etc/resolv.conf','utf8'))+'\n'+resolved);}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('root_required');
 const env=parseEnv(await readFile('/etc/po-puti/po-puti.env','utf8'));if(env.PUBLIC_ORIGIN!=='https://vputipoputka.ru'||env.DATA_DIR!=='/var/lib/po-puti')throw fail('unexpected_application');
 const release=await appHealth(),direct=testProxy();if(direct.ok){console.log('TELEGRAM_DIRECT_NETWORK_READY',JSON.stringify({certificateVerified:true,applicationHealthy:true}));return;}
 const os=parseEnv(await readFile('/etc/os-release','utf8'));if(os.ID!=='ubuntu'||os.VERSION_ID!=='24.04'||process.arch!=='x64')throw fail('supported_os_required');
 const memory=await readFile('/proc/meminfo','utf8');if(Number(memory.match(/^MemAvailable:\s+(\d+)/m)?.[1]||0)<1024*1024)throw fail('insufficient_spare_memory');
 for(const path of [cli,'/var/lib/cloudflare-warp','/etc/cloudflare-warp',key,source,drop])if(await exists(path))throw fail('existing_network_client_preserved');
 if(checked('ss',['-H','-ltn','( sport = :40000 )'],'port_inspection_failed').trim())throw fail('proxy_port_busy');
 const route=defaultRoute(),dns=await dnsState(),trust=hash(await readFile('/etc/ssl/certs/ca-certificates.crt')),backup='/var/backups/po-puti/telegram-network-'+randomUUID();await mkdir(backup,{mode:0o700});
 await writeFile(backup+'/precheck.json',JSON.stringify({release,route,dns,trust}),{mode:0o600,flag:'wx'});
 const publicKey=backup+'/repository.asc',ring=backup+'/repository.gpg';
 checked('curl',['--fail','--silent','--show-error','--connect-timeout','5','--max-time','15','https://pkg.cloudflareclient.com/pubkey.gpg','--output',publicKey],'official_repository_unreachable');
 const details=checked('gpg',['--show-keys','--with-colons',publicKey],'repository_key_invalid');if(!details.split('\n').some(x=>x.startsWith('fpr:')&&x.split(':')[9]===fingerprint))throw fail('repository_key_mismatch');
 checked('gpg',['--batch','--dearmor','--output',ring,publicKey],'repository_key_invalid');
 let keyWritten=false,repoWritten=false,installAttempted=false,registered=false;
 try{
  await writeFile(key,await readFile(ring),{flag:'wx',mode:0o644});keyWritten=true;await chmod(key,0o644);
  await writeFile(source,'deb [arch=amd64 signed-by='+key+'] https://pkg.cloudflareclient.com/ noble main\n',{flag:'wx',mode:0o644});await chmod(source,0o644);repoWritten=true;
  checked('apt-get',['update','-o','Acquire::Retries=0','-o','Acquire::https::Timeout=15','-o','Acquire::http::Timeout=15'],'repository_update_failed',120000);
  installAttempted=true;checked('apt-get',['install','-y','--no-install-recommends','--no-remove','cloudflare-mesh='+version],'client_install_failed',150000,{DEBIAN_FRONTEND:'noninteractive'});
  await mkdir(dropDir,{recursive:true,mode:0o755});await writeFile(drop,marker+'[Service]\nUMask=0077\nStateDirectoryMode=0700\nLogsDirectoryMode=0700\nCPUWeight=10\nNice=10\nMemoryMax=256M\nProtectHome=yes\nProtectSystem=strict\nReadWritePaths=/var/lib/cloudflare-warp /run/cloudflare-warp /var/log/cloudflare-warp\nInaccessiblePaths=/var/lib/po-puti /etc/po-puti /opt/po-puti\nCapabilityBoundingSet=\nCapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW CAP_SETUID CAP_SETGID\nAmbientCapabilities=\nAmbientCapabilities=CAP_NET_ADMIN CAP_NET_BIND_SERVICE CAP_NET_RAW CAP_SETUID CAP_SETGID\n',{flag:'wx',mode:0o644});
  checked('systemctl',['daemon-reload'],'daemon_reload_failed');checked('systemctl',['restart','warp-svc'],'network_client_start_failed');
  checked(cli,['--accept-tos','registration','new'],'free_registration_failed',45000);registered=true;
  checked(cli,['--accept-tos','mode','proxy'],'proxy_mode_unavailable');checked(cli,['--accept-tos','proxy','port','40000'],'proxy_port_failed');
  const registration=checked(cli,['--accept-tos','registration','show'],'free_registration_check_failed');if(!/Account type:\s*(?:Free|Limited)\b/i.test(registration)&&!/(?:"account_type"|"account_type_name")\s*:\s*"(?:Free|Limited)"/i.test(registration))throw fail('free_plan_not_confirmed');
  let result={ok:false};
  for(const protocol of ['MASQUE','WireGuard']){
   checked(cli,['--accept-tos','disconnect'],'proxy_disconnect_failed');checked(cli,['--accept-tos','tunnel','protocol','set',protocol],'documented_protocol_unavailable');checked(cli,['--accept-tos','connect'],'proxy_connect_failed');
   for(let n=0;n<8;n++){result=testProxy(proxy);if(result.ok)break;await new Promise(r=>setTimeout(r,1000));}if(result.ok)break;
  }
  if(!result.ok)throw fail('telegram_proxy_path_unavailable');
  const listeners=checked('ss',['-H','-ltn','( sport = :40000 )'],'proxy_listener_check_failed');if(!listeners.includes('127.0.0.1:40000')||listeners.split('\n').some(x=>x&&/(?:0\.0\.0\.0|\[::\]|\*):40000/.test(x)))throw fail('proxy_must_be_loopback_only');
  if(defaultRoute()!==route||await dnsState()!==dns||hash(await readFile('/etc/ssl/certs/ca-certificates.crt'))!==trust)throw fail('global_network_state_changed');
  if(await appHealth()!==release)throw fail('existing_application_changed');
  await chmod('/var/lib/cloudflare-warp',0o700);checked('systemctl',['enable','warp-svc'],'client_autostart_failed');
  console.log('TELEGRAM_PROXY_NETWORK_READY',JSON.stringify({proxy,certificateVerified:true,loopbackOnly:true,globalRouteAndDnsPreserved:true,freePlanConfirmed:true,existingApplicationsHealthy:true,backup}));
 }catch(e){
  if(installAttempted){if(registered)run(cli,['--accept-tos','disconnect']);if(registered)run(cli,['--accept-tos','registration','delete']);run('systemctl',['disable','--now','warp-svc']);run('apt-get',['remove','-y','--no-auto-remove','cloudflare-mesh'],90000,{DEBIAN_FRONTEND:'noninteractive'});}
  if((await exists(drop))&&(await readFile(drop,'utf8')).startsWith(marker))await rm(drop);if(repoWritten)await rm(source,{force:true});if(keyWritten)await rm(key,{force:true});run('systemctl',['daemon-reload']);
  console.log('TELEGRAM_PROXY_NETWORK_ROLLBACK',JSON.stringify({existingApplicationsHealthy:await appHealth().then(r=>r===release,()=>false),routePreserved:defaultRoute()===route,dnsPreserved:await dnsState()===dns,code:e.code||'preparation_failed'}));throw e;
 }
}
main().catch(e=>{console.error('TELEGRAM_NETWORK_PREPARATION_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'preparation_failed'));process.exitCode=1});
