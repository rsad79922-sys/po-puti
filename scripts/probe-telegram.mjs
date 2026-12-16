// Read-only provider diagnosis. Never print tokens, request URLs, response bodies or raw errors.
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {lookup} from 'node:dns/promises';
import {spawnSync} from 'node:child_process';
import {isIP} from 'node:net';
import {request} from 'node:https';
import {checkServerIdentity} from 'node:tls';

const config=process.argv[2]?parseEnv(readFileSync(process.argv[2],'utf8')):process.env;
const token=config.TELEGRAM_BOT_TOKEN||'';
const networkError=error=>({
 type:['TimeoutError','AbortError'].includes(error?.name)?'timeout':'network',
 code:['ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ECONNREFUSED','ECONNRESET','ENOTFOUND','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(error?.cause?.code)?error.cause.code:null
});
try{
 const records=await lookup('api.telegram.org',{all:true});
 console.log('TELEGRAM_DNS',JSON.stringify({ipv4:records.filter(r=>r.family===4).length,ipv6:records.filter(r=>r.family===6).length}));
}catch(error){console.log('TELEGRAM_DNS',JSON.stringify(networkError(error)))}
try{
 const response=await fetch('https://dns.google/resolve?name=api.telegram.org&type=A',{redirect:'error',signal:AbortSignal.timeout(6000)});
 const data=await response.json();const addresses=(data.Answer||[]).filter(r=>r.type===1&&isIP(r.data)===4).map(r=>r.data);
 console.log('TELEGRAM_PUBLIC_DNS',JSON.stringify({http:response.status,answerCount:addresses.length}));
 for(const address of addresses.slice(0,3)){
  const result=spawnSync('curl',['-4','--noproxy','*','--resolve','api.telegram.org:443:'+address,'--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code} %{time_connect} %{time_appconnect}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
  const metrics=(result.stdout||'').trim().split(' ');
  console.log('TELEGRAM_RESOLVED_HTTPS',JSON.stringify({exit:result.status,http:Number(metrics[0])||0,tcpEstablished:Number(metrics[1])>0,tlsEstablished:Number(metrics[2])>0}));
 }
}catch(error){console.log('TELEGRAM_PUBLIC_DNS',JSON.stringify(networkError(error)))}
try{
 const response=await fetch('https://api.telegram.org/',{redirect:'manual',signal:AbortSignal.timeout(6000)});
 console.log('TELEGRAM_HTTPS',JSON.stringify({http:response.status}));await response.body?.cancel();
}catch(error){console.log('TELEGRAM_HTTPS',JSON.stringify(networkError(error)))}
for(const sendServerName of [true,false])await new Promise(resolve=>{
 const req=request('https://api.telegram.org/',{method:'GET',family:4,servername:sendServerName?'api.telegram.org':'',rejectUnauthorized:true,checkServerIdentity:(_,certificate)=>checkServerIdentity('api.telegram.org',certificate),signal:AbortSignal.timeout(6000)},res=>{
  console.log('TELEGRAM_VERIFIED_TLS',JSON.stringify({sendServerName,http:res.statusCode}));res.destroy();resolve();
 });
 req.on('error',error=>{console.log('TELEGRAM_VERIFIED_TLS',JSON.stringify({sendServerName,...networkError(error)}));resolve()});req.end();
});
for(const tls of ['1.2','1.3']){
 const result=spawnSync('curl',['-4','--noproxy','*','--tlsv'+tls,'--tls-max',tls,'--http1.1','--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
 console.log('TELEGRAM_IPV4_TLS',JSON.stringify({tls,exit:result.status,http:/^\d{3}$/.test(result.stdout||'')?Number(result.stdout):null}));
}
if(process.argv[2]){
 // Check only already configured routes. URLs/credentials/addresses stay local;
 // the probe sends no bot token and retains normal TLS certificate validation.
 let proxySources=[process.env,config];
 for(const path of ['/etc/environment','/etc/po-puti/routing.env'])try{proxySources.push(parseEnv(readFileSync(path,'utf8')))}catch{}
 try{const p=spawnSync('systemctl',['show','po-puti','-p','MainPID','--value'],{encoding:'utf8',timeout:3000}).stdout.trim();if(/^\d+$/.test(p)&&Number(p)>1)proxySources.push(Object.fromEntries(readFileSync('/proc/'+p+'/environ','utf8').split('\0').filter(s=>s.includes('=')).map(s=>{const i=s.indexOf('=');return[s.slice(0,i),s.slice(i+1)]})));}catch{}
 const proxy=proxySources.map(s=>s.HTTPS_PROXY||s.https_proxy||s.ALL_PROXY||s.all_proxy).find(Boolean);
 const ipv6=spawnSync('ip',['-j','-6','address','show','scope','global'],{encoding:'utf8',timeout:3000});let hasGlobalIpv6=null;try{hasGlobalIpv6=JSON.parse(ipv6.stdout||'[]').some(i=>(i.addr_info||[]).some(a=>a.scope==='global'))}catch{}
 const netplan=spawnSync('netplan',['get'],{encoding:'utf8',timeout:5000,maxBuffer:500000}),networkMeta=spawnSync('python3',['-c',"import sys,json,ipaddress,yaml\nd=yaml.safe_load(sys.stdin.read()) or {}\nn=d.get('network',d); interfaces=[v for kind in ('ethernets','bonds','bridges','vlans') for v in (n.get(kind,{}) or {}).values() if isinstance(v,dict)]\ncount=0\nfor v in interfaces:\n for address in v.get('addresses',[]) or []:\n  try: count+=ipaddress.ip_interface(address).version==6\n  except (ValueError,TypeError): pass\nprint(json.dumps({'configuredIpv6Addresses':count,'dhcp6Enabled':any(v.get('dhcp6') is True for v in interfaces)}))"],{input:netplan.status===0?netplan.stdout:'',encoding:'utf8',timeout:3000});
 let configuredNetwork={configurationReadable:false};try{if(netplan.status===0&&networkMeta.status===0)configuredNetwork={configurationReadable:true,...JSON.parse(networkMeta.stdout)}}catch{}
 const kernel=spawnSync('sysctl',['-n','net.ipv6.conf.all.disable_ipv6'],{encoding:'utf8',timeout:3000}),default6=spawnSync('ip',['-6','route','show','default'],{encoding:'utf8',timeout:3000});
 console.log('TELEGRAM_EXISTING_NETWORK_PATHS',JSON.stringify({configuredProxyPresent:!!proxy,globalIpv6AddressPresent:hasGlobalIpv6,...configuredNetwork,kernelIpv6Disabled:kernel.status===0?kernel.stdout.trim()==='1':null,defaultIpv6RoutePresent:default6.status===0?!!default6.stdout.trim():null}));
 if(proxy){const p=spawnSync('curl',['--silent','--show-error','--connect-timeout','4','--max-time','7','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{env:{...process.env,HTTPS_PROXY:proxy,https_proxy:proxy,NO_PROXY:'localhost,127.0.0.1,::1',no_proxy:'localhost,127.0.0.1,::1'},encoding:'utf8',timeout:9000});console.log('TELEGRAM_EXISTING_PROXY_HTTPS',JSON.stringify({exit:p.status,http:/^\d{3}$/.test(p.stdout||'')?Number(p.stdout):null}));}
 // Inspect locally; raw rules never leave the VPS. Export only a coarse diagnostic flag.
 const result=spawnSync('iptables',['-S','OUTPUT'],{encoding:'utf8',timeout:5000});
 const rules=result.stdout||'';
 const mayFilter=result.status===0?(!rules.includes('-P OUTPUT ACCEPT')||/^-A OUTPUT /m.test(rules)):null;
 console.log('TELEGRAM_OUTBOUND_FILTER_CHECK',JSON.stringify({localOutputFilterMayRestrictConnections:mayFilter}));
 try{
  const address=(await lookup('api.telegram.org',{family:4})).address;
  const result=spawnSync('ip',['-j','route','get',address],{encoding:'utf8',timeout:5000});
  const routes=JSON.parse(result.stdout||'[]');
  console.log('TELEGRAM_ROUTE_CHECK',JSON.stringify({routeAvailable:result.status===0&&routes.length>0,blockedRoute:routes.some(r=>['blackhole','unreachable','prohibit','throw'].includes(r.type))}));
 }catch{console.log('TELEGRAM_ROUTE_CHECK',JSON.stringify({checkAvailable:false}))}
 const nft=spawnSync('nft',['-j','list','ruleset'],{encoding:'utf8',timeout:5000});
 try{
  const rules=JSON.parse(nft.stdout||'{}').nftables||[];
  const outputs=rules.flatMap(r=>r.chain?.hook==='output'&&['ip','inet'].includes(r.chain.family)?[r.chain]:[]);
  const pending=[...outputs],seen=new Set();let filter=false,dynamic=false;
  while(pending.length&&seen.size<256){
   const chain=pending.shift(),key=[chain.family,chain.table,chain.name].join('/');if(seen.has(key))continue;seen.add(key);
   if(chain.policy==='drop')filter=true;
   for(const rule of rules.flatMap(r=>r.rule?.family===chain.family&&r.rule?.table===chain.table&&r.rule?.chain===chain.name?[r.rule]:[]))for(const expr of rule.expr||[]){
    if('drop' in expr||'reject' in expr||'queue' in expr)filter=true;
    if('vmap' in expr)dynamic=true;
    const target=expr.jump?.target||expr.goto?.target;if(target){const next=rules.find(r=>r.chain?.family===chain.family&&r.chain?.table===chain.table&&r.chain?.name===target)?.chain;if(next)pending.push(next);else dynamic=true;}
   }
  }
  console.log('TELEGRAM_NFT_OUTPUT_CHECK',JSON.stringify({checkAvailable:nft.status===0,outputRestrictionPossible:filter,dynamicVerdictRequiresInspection:dynamic||pending.length>0}));
 }catch{console.log('TELEGRAM_NFT_OUTPUT_CHECK',JSON.stringify({checkAvailable:false}))}
}
{
 const result=spawnSync('curl',['-6','--noproxy','*','--connect-timeout','4','--max-time','6','--silent','--output','/dev/null','--write-out','%{http_code}','https://api.telegram.org/'],{encoding:'utf8',timeout:8000});
 console.log('TELEGRAM_IPV6_HTTPS',JSON.stringify({exit:result.status,http:/^\d{3}$/.test(result.stdout||'')?Number(result.stdout):null}));
}
if(!token)console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:false}));
else if(!/^\d+:[\w-]{25,}$/.test(token))console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:false,surroundingWhitespace:token!==token.trim()}));
else try{
 const response=await fetch('https://api.telegram.org/bot'+token+'/getMe',{method:'POST',headers:{'content-type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(12000)});
 const data=await response.json().catch(()=>null),username=data?.result?.username;
 console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:true,http:response.status,ok:data?.ok===true,isBot:data?.result?.is_bot===true,username:/^[A-Za-z0-9_]{5,32}$/.test(username||'')?username:null}));
}catch(error){console.log('TELEGRAM_IDENTITY',JSON.stringify({tokenPresent:true,formatValid:true,...networkError(error)}))}
