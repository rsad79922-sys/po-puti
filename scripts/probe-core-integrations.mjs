// Read-only VPS probe. No emails/messages, callback changes or account writes.
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {execFileSync} from 'node:child_process';
import {readlink} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const config=parseEnv(await readFile(process.argv[2]||'/etc/po-puti/po-puti.env','utf8'));
let applicationDirectory='/opt/po-puti';
// systemd drop-ins may override the base env file; inspect effective values in
// memory only. Never return the process environment or credentials.
try{
 const pid=execFileSync('systemctl',['show','po-puti.service','--property=MainPID','--value'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(!/^[1-9]\d*$/.test(pid))throw Error();
 const keys=['SMTP_HOST','SMTP_PORT','SMTP_SECURE','SMTP_USER','SMTP_PASSWORD','EMAIL_AUTH_SECRET','EMAIL_AUTH_ENABLED','TELEGRAM_BOT_TOKEN','MAX_BOT_TOKEN','FCM_PROJECT_ID','RUSTORE_PUSH_PROJECT_ID'];
 const entries=(await readFile('/proc/'+pid+'/environ','utf8')).split('\0');
 for(const name of keys){const entry=entries.find(s=>s.startsWith(name+'='));if(entry!==undefined)config[name]=entry.slice(name.length+1)}
 const cwd=await readlink('/proc/'+pid+'/cwd');if(cwd.startsWith('/opt/po-puti'))applicationDirectory=cwd;
}catch{}
const report={email:{enabled:config.EMAIL_AUTH_ENABLED!=='0',configured:['SMTP_HOST','SMTP_USER','SMTP_PASSWORD','EMAIL_AUTH_SECRET'].every(k=>!!config[k])},telegram:{configured:!!config.TELEGRAM_BOT_TOKEN},max:{configured:!!config.MAX_BOT_TOKEN},push:{fcmConfigured:!!config.FCM_PROJECT_ID,rustoreConfigured:!!config.RUSTORE_PUSH_PROJECT_ID}};
if(report.email.configured)try{
 const nodemailer=createRequire(pathToFileURL(applicationDirectory+'/package.json'))('nodemailer');
 report.email.moduleLoaded=true;
 const port=Number(config.SMTP_PORT||465),secure=config.SMTP_SECURE==='1'||(config.SMTP_SECURE!=='0'&&port===465);
 const smtp=nodemailer.createTransport({host:config.SMTP_HOST,port,secure,requireTLS:!secure,auth:{user:config.SMTP_USER,pass:config.SMTP_PASSWORD},connectionTimeout:5000,greetingTimeout:5000,socketTimeout:8000});
 try{report.email.smtpVerified=await smtp.verify()}finally{smtp.close()}
}catch(error){report.email.smtpVerified=false;report.email.failure=['EAUTH','ESOCKET','ETIMEDOUT','EDNS','ECONNECTION','ERR_MODULE_NOT_FOUND'].includes(error.code)?error.code:'NETWORK_OR_TLS'}
if(report.telegram.configured)try{
 const r=await fetch('https://api.telegram.org/bot'+config.TELEGRAM_BOT_TOKEN+'/getMe',{redirect:'error',signal:AbortSignal.timeout(10000)});const d=await r.json();report.telegram.identityVerified=r.ok&&d.ok===true&&d.result?.is_bot===true;report.telegram.http=r.status;
}catch(error){report.telegram.identityVerified=false;report.telegram.failure=['ENOTFOUND','ECONNREFUSED','ECONNRESET','EAI_AGAIN','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code)?error.cause.code:'NETWORK_OR_TLS'}
if(report.max.configured)try{
 const r=await fetch('https://platform-api.max.ru/me',{headers:{Authorization:config.MAX_BOT_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});const d=await r.json();report.max.identityVerified=r.ok&&d.is_bot===true;
}catch{report.max.identityVerified=false}
console.log('CORE_INTEGRATIONS_READ_ONLY '+JSON.stringify(report));
