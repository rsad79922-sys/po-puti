// Read-only provider diagnosis. Never print tokens, request URLs, response bodies or raw errors.
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {lookup} from 'node:dns/promises';
import {spawnSync} from 'node:child_process';
import {isIP} from 'node:net';

const config=process.argv[2]?parseEnv(readFileSync(process.argv[2],'utf8')):process.env;
const token=config.TELEGRAM_BOT_TOKEN||'';
const networkError=error=>({
 type:['TimeoutError','AbortError'].includes(error?.name)?'timeout':'network',
 code:['ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ECONNREFUSED','ECONNRESET','ENOTFOUND','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(error?.cause?.code)?error.cause.code:null
});
try{
 const records=await lookup('api.telegram.org',{all:true});
 console.log('TELEGRAM_DNS',JSON.stringify({records}));
}catch(error){console.log('TELEGRAM_DNS',JSON.stringify(networkError(error)))}
try{
 const response=await fetch('https://dns.google/resolve?name=api.telegram.org&type=A',{redirect:'error',signal:AbortSignal.timeout(6000)});
 const data=await response.json();const addresses=(data.Answer||[]).filter(r=>r.type===1&&isIP(r.data)===4).map(r=>r.data);
 console.log('TELEGRAM_PUBLIC_DNS',JSON.stringify({http:response.status,addresses}));
 for(const address of addresses.slice(0,3)){
  const result=spawnSync('curl',['-4','--noproxy','*','--resolve','api.telegram.org:443:'+address,'--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
  console.log('TELEGRAM_RESOLVED_HTTPS',JSON.stringify({address,exit:result.status,http:/^\d{3}$/.test(result.stdout||'')?Number(result.stdout):null}));
 }
}catch(error){console.log('TELEGRAM_PUBLIC_DNS',JSON.stringify(networkError(error)))}
try{
 const response=await fetch('https://api.telegram.org/',{redirect:'manual',signal:AbortSignal.timeout(6000)});
 console.log('TELEGRAM_HTTPS',JSON.stringify({http:response.status}));await response.body?.cancel();
}catch(error){console.log('TELEGRAM_HTTPS',JSON.stringify(networkError(error)))}
for(const tls of ['1.2','1.3']){
 const result=spawnSync('curl',['-4','--noproxy','*','--tlsv'+tls,'--tls-max',tls,'--http1.1','--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
 console.log('TELEGRAM_IPV4_TLS',JSON.stringify({tls,exit:result.status,http:/^\d{3}$/.test(result.stdout||'')?Number(result.stdout):null}));
}
{
 const result=spawnSync('curl',['-6','--noproxy','*','--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
 console.log('TELEGRAM_IPV6_HTTPS',JSON.stringify({exit:result.status,http:/^\d{3}$/.test(result.stdout||'')?Number(result.stdout):null}));
}
if(process.argv[2]){
 for(const command of ['iptables','ip6tables']){
  const result=spawnSync(command,['-S','OUTPUT'],{encoding:'utf8',timeout:5000});
  // Only rule counts/policy and Telegram-specific rules; never export unrelated network configuration.
  const rules=(result.stdout||'').trim().split('\n');
  console.log('TELEGRAM_LOCAL_FIREWALL',JSON.stringify({family:command,exit:result.status,policy:rules.find(r=>r.startsWith('-P OUTPUT '))||null,rules:rules.filter(r=>r.includes('-A OUTPUT ')).length,telegramRules:rules.filter(r=>/149\.154\.|91\.108\./.test(r))}));
 }
}
if(!token)console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:false}));
else if(!/^\d+:[\w-]{25,}$/.test(token))console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:false,surroundingWhitespace:token!==token.trim()}));
else try{
 const response=await fetch('https://api.telegram.org/bot'+token+'/getMe',{method:'POST',headers:{'content-type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(12000)});
 const data=await response.json().catch(()=>null),username=data?.result?.username;
 console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:true,http:response.status,ok:data?.ok===true,isBot:data?.result?.is_bot===true,username:/^[A-Za-z0-9_]{5,32}$/.test(username||'')?username:null}));
}catch(error){console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:true,...networkError(error)}))}
