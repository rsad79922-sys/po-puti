// Read-only public routing and SSH reachability. No credentials, IP addresses,
// cookies, response bodies, personal data or raw connection errors are printed.
import {resolve4} from 'node:dns/promises';
import {isIP,createConnection} from 'node:net';
const addresses=async host=>{try{return isIP(host)===4?[host]:await resolve4(host)}catch{return []}};
async function endpoint(label,url){try{
 const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000)}),body=await r.text();
 if(body.length>2000000)throw Error();
 const result={label,http:r.status,contentType:r.headers.get('content-type'),title:body.match(/<title[^>]*>([^<]*)/i)?.[1]||null,frameOptions:r.headers.get('x-frame-options'),frameAncestors:r.headers.get('content-security-policy')?.match(/frame-ancestors\s+([^;]+)/i)?.[1]||null};
 if(r.headers.has('location')){const u=new URL(r.headers.get('location'),url);result.redirectHost=u.hostname;result.redirectPath=u.pathname;}
 try{const j=JSON.parse(body);for(const k of ['ok','backend','version','release'])if(['string','boolean'].includes(typeof j[k]))result[k]=String(j[k]).slice(0,100)}catch{}
 console.log('VK_PUBLIC_ROUTING',JSON.stringify(result));
 }catch(e){const code=e?.cause?.code||e?.code;console.log('VK_PUBLIC_ROUTING',JSON.stringify({label,error:'endpoint_unavailable',errorCode:typeof code==='string'&&/^[A-Z0-9_]{1,60}$/.test(code)?code:e?.name==='TimeoutError'?'TIMEOUT':null}));}}
function sshReachability(){return new Promise(resolve=>{
 const host=process.env.DEPLOY_HOST||'',port=Number(process.env.DEPLOY_PORT||22);if(!host||!Number.isInteger(port)||port<1||port>65535){resolve({configured:false});return}
 let done=false,connected=false;const finish=result=>{if(done)return;done=true;socket.destroy();resolve({configured:true,connected,...result})};
 const socket=createConnection({host,port});socket.setTimeout(8000);socket.once('connect',()=>{connected=true});socket.once('data',data=>finish({sshBanner:data.toString('utf8',0,50).startsWith('SSH-')}));socket.once('timeout',()=>finish({reason:'timeout'}));socket.once('error',e=>finish({reason:({ECONNREFUSED:'connection_refused',ENOTFOUND:'dns_failed',ENETUNREACH:'network_unreachable',ECONNRESET:'connection_reset'})[e.code]||'connection_failed'}));socket.once('end',()=>finish({reason:'connection_closed'}));
 });}
await Promise.all([
 endpoint('miniapp-api','https://api.vputipoputka.ru/vk-miniapp/'),endpoint('miniapp-main','https://vputipoputka.ru/vk-miniapp/'),endpoint('main-health','https://vputipoputka.ru/api/health'),
 (async()=>{const [site,api,deploy]=await Promise.all([addresses('vputipoputka.ru'),addresses('api.vputipoputka.ru'),addresses(process.env.DEPLOY_HOST||'')]);console.log('VK_SERVER_DNS_CLASSIFICATION',JSON.stringify({publicSiteResolved:!!site.length,apiResolved:!!api.length,apiMatchesSite:site.some(x=>api.includes(x)),deployResolved:!!deploy.length,deployMatchesSite:site.some(x=>deploy.includes(x))}));})(),
 (async()=>console.log('VK_SERVER_SSH_REACHABILITY',JSON.stringify(await sshReachability())))()
]);
