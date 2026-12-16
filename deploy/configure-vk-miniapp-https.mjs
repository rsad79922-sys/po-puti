// Repair only the existing api-domain virtual host. Existing nutrition routes
// keep their upstream; the registered Mini App prefix uses the existing Po Puti.
import {readFile,mkdir,lstat,writeFile,rename,symlink,readlink,copyFile,chmod,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {join,resolve,dirname} from 'node:path';
const domain='api.vputipoputka.ru',site='/etc/nginx/sites-available/po-puti-vk-miniapp',link='/etc/nginx/sites-enabled/po-puti-vk-miniapp';
const cert='/etc/letsencrypt/live/'+domain,hook='/etc/letsencrypt/renewal-hooks/deploy/po-puti-vk-miniapp-reload';
const marker='# Po Puti existing VK Mini App 54885524\n';
const hookText='#!/bin/sh\n# Po Puti Mini App certificate reload\nset -eu\n/usr/sbin/nginx -t\n/bin/systemctl reload nginx\n';
const fail=code=>Object.assign(Error('HTTPS repair failed; private output withheld'),{code});
const run=(c,a,timeout=20000)=>spawnSync(c,a,{encoding:'utf8',timeout,maxBuffer:3000000});
function checked(c,a,code,timeout){const r=run(c,a,timeout);if(r.status!==0)throw fail(code);return r.stdout;}
async function exists(path){try{return await lstat(path)}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function configuration(tls){return marker+[
 'server {','    listen 80;','    listen [::]:80;','    server_name '+domain+';',
 '    location ^~ /.well-known/acme-challenge/ { root /var/www/letsencrypt; }',
 '    location / { return 308 https://'+domain+'$request_uri; }','}',
 ...(tls?[
 'server {','    listen 443 ssl http2;','    listen [::]:443 ssl http2;','    server_name '+domain+';',
 '    ssl_certificate '+cert+'/fullchain.pem;','    ssl_certificate_key '+cert+'/privkey.pem;',
 '    ssl_protocols TLSv1.2 TLSv1.3;','    add_header Strict-Transport-Security "max-age=31536000" always;',
 '    client_max_body_size 1m;',
 '    location ^~ /vk-miniapp/ {',
 '        proxy_pass http://127.0.0.1:8080;','        proxy_http_version 1.1;',
 '        proxy_set_header Host $host;','        proxy_set_header X-Real-IP $remote_addr;',
 '        proxy_set_header X-Forwarded-For $remote_addr;','        proxy_set_header X-Forwarded-Proto https;',
 '        proxy_connect_timeout 5s;','        proxy_read_timeout 30s;','    }',
 '    location / {',
 '        proxy_pass http://127.0.0.1:3400;','        proxy_http_version 1.1;',
 '        proxy_set_header Host $host;','        proxy_set_header X-Real-IP $remote_addr;',
 '        proxy_set_header X-Forwarded-For $remote_addr;','        proxy_set_header X-Forwarded-Proto https;','    }','}'
 ]:[]),''
].join('\n');}
async function atomic(text){const temp=site+'.poputi-new';try{await writeFile(temp,text,{mode:0o644,flag:'wx'});await rename(temp,site);}finally{await rm(temp,{force:true});}}
function reload(){checked('nginx',['-t'],'nginx_validation_failed');checked('systemctl',['reload','nginx'],'nginx_reload_failed');}
async function health(){const a=await fetch('http://127.0.0.1:8080/api/health',{signal:AbortSignal.timeout(5000)}),app=await a.json();const b=await fetch('http://127.0.0.1:3400/',{signal:AbortSignal.timeout(5000)});await b.body?.cancel();if(!a.ok||app.ok!==true||!b.ok)throw fail('existing_applications_unhealthy');return app.release;}
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('root_required');
 const before=await health(),backup=join('/var/backups/po-puti','vk-miniapp-https-'+randomUUID());await mkdir(backup,{mode:0o700});
 const s=await exists(site);let previous=null;if(s){if(!s.isFile()||s.isSymbolicLink())throw fail('site_file_unsafe');previous=await readFile(site,'utf8');if(!previous.startsWith(marker))throw fail('unrecognized_site_file');await copyFile(site,join(backup,'site-before'));await chmod(join(backup,'site-before'),0o600);}
 const ls=await exists(link);if(ls&&(!ls.isSymbolicLink()||resolve(dirname(link),await readlink(link))!==site))throw fail('enabled_site_unsafe');
 const all=checked('nginx',['-T'],'nginx_inspection_failed');
 if(!s&&/server_name[^;]*\bapi\.vputipoputka\.ru\b/.test(all))throw fail('api_domain_already_managed');
 checked('tar',['-C','/etc','-czf',join(backup,'nginx-before.tar.gz'),'nginx'],'nginx_backup_failed');await chmod(join(backup,'nginx-before.tar.gz'),0o600);
 let linked=false,modified=false;
 try{
  await mkdir('/var/www/letsencrypt',{recursive:true,mode:0o755});
  await atomic(configuration(false));modified=true;if(!ls){await symlink('../sites-available/po-puti-vk-miniapp',link);linked=true;}reload();
  checked('certbot',['certonly','--webroot','--webroot-path','/var/www/letsencrypt','--cert-name',domain,'--domain',domain,'--non-interactive','--keep-until-expiring'],'certificate_issue_failed',180000);
  checked('openssl',['x509','-in',cert+'/fullchain.pem','-noout','-checkhost',domain],'certificate_name_invalid');
  checked('openssl',['x509','-in',cert+'/fullchain.pem','-noout','-checkend','0'],'certificate_expired');
  await atomic(configuration(true));reload();
  const hs=await exists(hook);if(hs){if(!hs.isFile()||hs.isSymbolicLink()||await readFile(hook,'utf8')!==hookText)throw fail('renewal_hook_conflict');}else{await mkdir(dirname(hook),{recursive:true,mode:0o755});await writeFile(hook,hookText,{mode:0o750,flag:'wx'});}
  let status='',tlsReady=false;
  for(let n=0;n<10;n++){const probe=run('curl',['--noproxy','*','--silent','--show-error','--connect-timeout','2','--max-time','4','--resolve',domain+':443:127.0.0.1','--output','/dev/null','--write-out','%{http_code}','https://'+domain+'/vk-miniapp/'],6000);status=(probe.stdout||'').trim();if(probe.status===0&&/^[1-5][0-9]{2}$/.test(status)){tlsReady=true;break;}const reason=/subject.*name|alternative.*name|no alternative certificate/i.test(probe.stderr||'')?'hostname_mismatch':/issuer|certificate authority|certificate chain|unable to get local/i.test(probe.stderr||'')?'issuer_trust':probe.status===7?'connect_failed':'tls_or_connection';console.log('VK_MINIAPP_TLS_WAIT',JSON.stringify({attempt:n+1,exit:probe.status,reason}));await new Promise(r=>setTimeout(r,500));}
  if(!tlsReady)throw fail('local_https_validation_failed');
  if(await health()!==before)throw fail('existing_application_changed');
  console.log('VK_MINIAPP_HTTPS_READY',JSON.stringify({domain,certificateVerified:true,miniappHttp:Number(status),pageReady:status==='200',existingApplicationsHealthy:true,backup}));
 }catch(e){if(modified){if(previous!==null)await atomic(previous);else await rm(site,{force:true});if(linked)await rm(link,{force:true});try{reload()}catch{}console.log('VK_MINIAPP_HTTPS_ROLLBACK',JSON.stringify({existingApplicationsHealthy:await health().then(()=>true,()=>false)}));}throw e;}
}
main().catch(e=>{console.error('VK_MINIAPP_HTTPS_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'https_repair_failed'));process.exitCode=1;});
