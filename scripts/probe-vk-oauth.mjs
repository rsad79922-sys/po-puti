// Public authorization-parameter validation only. No cookies, credentials, login,
// permission grants, token receipt or API writes. Never print redirect URLs/bodies.
import {randomBytes,createHash} from 'node:crypto';
const appId=process.env.VK_APPLICATION_ID||process.argv[2]||'';
if(!/^\d{1,20}$/.test(appId))throw Error('A public VK application ID is required');
if(process.env.VK_SCOPE_PHASE==='network'){await import('./probe-vk-miniapp-network.mjs');process.exit(0);}
const hosts=new Set(['oauth.vk.com','oauth.vk.ru','id.vk.com','id.vk.ru','login.vk.com','login.vk.ru']);
if(process.env.VK_SCOPE_PHASE==='guide'){
 const urls=process.env.VK_GUIDE_KIND==='bridge'?['https://dev.vk.ru/ru/bridge/VKWebAppGetAuthToken']:process.env.VK_GUIDE_KIND==='capabilities'?['https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/work-with-user-info/scopes','https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/migration-from-dev-vk-com']:['https://id.vk.ru/business/go/docs/ru/vkid/latest/vk-id/connection/create-application','https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/create-application'];
 for(const address of urls)try{
  const response=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(15000)});if(response.status>=300&&response.status<400){const next=new URL(response.headers.get('location')||'',address);console.log('VK_PUBLIC_CONNECTION_GUIDE',JSON.stringify({address,http:response.status,redirectHost:next.hostname,redirectPath:next.pathname}));continue;}
  const html=await response.text();if(html.length>3000000)throw Error('guide_too_large');
  const plain=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<\/(?:p|li|div|h[1-6])>/gi,'\n').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/[ \t]+/g,' ');
  const relevant=plain.split('\n').map(s=>s.trim()).filter(s=>/домен|redirect|сайт|платформ|приложени|настрой|кабинет|адрес|web|wall|стен|публикац|VK API|scope|прав|доступ|токен|срок|секунд|сут|expires|offline|сервер/i.test(s)).slice(-60).join('\n').slice(0,14000);
  const expiryDetails=process.env.VK_GUIDE_KIND==='bridge'?[...plain.matchAll(/expires|local_access_token/gi)].slice(-8).map(m=>plain.slice(Math.max(0,m.index-1700),m.index+900).replace(/vk[12]\.[A-Za-z0-9._-]+/g,'[example token omitted]')):[];
  const links=[...html.matchAll(/href=["']([^"']+)["']/g)].map(m=>{try{const u=new URL(m[1],address);return ['id.vk.ru','id.vk.com'].includes(u.hostname)&&!u.pathname.includes('/docs/')&&/(?:accounts|settings|^\/(?:about\/)?business\/go\/?$)/i.test(u.pathname)?u.origin+u.pathname:null}catch{return null}}).filter(Boolean);
  console.log('VK_PUBLIC_CONNECTION_GUIDE',JSON.stringify({address,http:response.status,title:html.match(/<title[^>]*>([^<]*)/i)?.[1]||null,relevant,expiryDetails,links:[...new Set(links)].slice(0,15)}));
 }catch{console.log('VK_PUBLIC_CONNECTION_GUIDE',JSON.stringify({address,error:'public_guide_unavailable'}));}
 process.exit(0);
}
async function probe(scope,variant={}){
 const serverCode=process.env.VK_SCOPE_PHASE==='server-code',pkce=['pkce','entry','registered-entry'].includes(process.env.VK_SCOPE_PHASE),first=new URL(variant.host?'https://'+variant.host+'/authorize':pkce?'https://id.vk.com/authorize':'https://oauth.vk.com/authorize');
 for(const [k,v] of Object.entries({client_id:appId,display:'page',redirect_uri:variant.redirect||(pkce?'https://vputipoputka.ru/api/bots/vk/oauth/callback':serverCode?'https://api.vputipoputka.ru/vk-miniapp/':'https://oauth.vk.com/blank.html'),response_type:pkce||serverCode?'code':'token',v:'5.199',state:randomBytes(24).toString('hex')}))first.searchParams.set(k,v);
 if(pkce){const verifier=randomBytes(32).toString('base64url');first.searchParams.set('code_challenge',createHash('sha256').update(verifier).digest('base64url'));first.searchParams.set('code_challenge_method','S256');}
 if(['entry','registered-entry'].includes(process.env.VK_SCOPE_PHASE)){first.searchParams.delete('display');first.searchParams.delete('v');}
 if(variant.sdk){first.searchParams.set('app_id',appId);first.searchParams.set('sdk_type','vkid');first.searchParams.set('v','2.6.1');first.searchParams.set('prompt','');}
 if(scope!==null)first.searchParams.set('scope',scope);
 const summary={applicationId:appId,requestedScope:scope??'default',...(variant.name?{variant:variant.name}:{})};let url=first;
 try{
  for(let n=0;n<6;n++){
   const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000)});
   if([301,302,303,307,308].includes(response.status)){
    const location=response.headers.get('location');await response.body?.cancel();if(!location)return {...summary,error:'redirect_without_location'};
    const next=new URL(location,url);
    if(next.protocol!=='https:'||!hosts.has(next.hostname)||next.username||next.password||next.port)return {...summary,error:'redirect_outside_official_auth_hosts'};
    const query=new URLSearchParams(next.hash.slice(1));
    if(['access_token','code','id_token'].some(k=>next.searchParams.has(k)||query.has(k)))return {...summary,error:'unexpected_credential_in_redirect'};
    url=next;continue;
   }
   const text=await response.text();if(text.length>2000000)return {...summary,error:'response_too_large'};
   const result={...summary,http:response.status,responseHost:url.hostname};
   try{
    const body=JSON.parse(text);
    for(const k of ['error','error_description'])if(typeof body[k]==='string')result[k]=body[k].replace(/[\r\n]/g,' ').slice(0,200);
    result.json=true;
   }catch{
    const title=text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
    result.html=true;result.title=title?.replace(/\s+/g,' ').trim().slice(0,120)||null;
    if(pkce||serverCode){
     result.scriptUrls=[...text.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].slice(0,12).map(m=>{try{const u=new URL(m[1],url);return u.protocol==='https:'?u.origin+u.pathname:null}catch{return null}}).filter(Boolean);
     result.bootstrapKeys=[...new Set([...text.matchAll(/\b(?:window|globalThis)\.([A-Za-z_$][\w$]*)\s*=/g)].map(m=>m[1]))].slice(0,20);
     result.publicErrorMarkers=['invalid_client','invalid_scope','invalid_redirect_uri','invalid_request','redirect_uri_mismatch','Ошибка загрузки'].filter(s=>text.includes(s));
     result.mentionsOwnApp=text.includes(appId);
     const init=text.match(/window\.init\s*=\s*(\{[\s\S]*?\});/);
     result.authorizationEntryAccepted=null;
     if(init)try{const data=JSON.parse(init[1]);result.initKeys=Object.keys(data).slice(0,40);const errors=[];const walk=(v,path='',depth=0)=>{if(depth>6||!v||typeof v!=='object')return;for(const [k,value]of Object.entries(v)){const p=path?path+'.'+k:k;if(typeof value==='object')walk(value,p,depth+1);else if(/error|app_type|appType/.test(p)&&['string','number','boolean'].includes(typeof value))errors.push({field:p,value:String(value).replace(/[\r\n]/g,' ').replace(/vk[12]\.[A-Za-z0-9._-]+/g,'[redacted]').slice(0,300)});}};walk(data);result.initialErrors=errors.slice(0,20);if(data.data&&typeof data.data==='object')result.authorizationEntryAccepted=!data.data.auth_error;if(data.data?.auth_error){result.error=String(data.data.auth_error.code||'vk_authorization_entry_rejected').slice(0,100);result.error_description=String(data.data.auth_error.message||'').slice(0,300);}result.requestedCallback=first.searchParams.get('redirect_uri');result.initialParamKeys=Object.keys(data.params||{}).slice(0,25);result.redirectEchoMatches=typeof data.params?.redirect_uri==='string'?data.params.redirect_uri===result.requestedCallback:null;}catch{result.initParseFailed=true;}
    }
   }
   return result;
  }
  return {...summary,error:'too_many_redirects'};
 }catch(error){return {...summary,error:['AbortError','TimeoutError'].includes(error?.name)?'network_timeout':'network_or_response_error'};}
}
const scopes=process.env.VK_SCOPE_PHASE==='pkce'?['wall']:process.env.VK_SCOPE_PHASE==='additional'?['wall,offline','wall,groups']:[null,'wall','wall,groups,offline'];
const results=process.env.VK_SCOPE_PHASE==='server-code'?await Promise.all([
 probe('wall',{name:'legacy-code-registered-miniapp',host:'oauth.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/'}),
 probe(null,{name:'legacy-code-default-registered',host:'oauth.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/'}),
 probe('wall,offline',{name:'legacy-code-offline-registered',host:'oauth.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/'}),
 probe('wall',{name:'legacy-code-registered-api-callback',host:'oauth.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/oauth/callback'}),
 probe('wall',{name:'legacy-code-current-main-callback',host:'oauth.vk.com',redirect:'https://vputipoputka.ru/api/bots/vk/oauth/callback'})
 ,probe('wall',{name:'legacy-code-blank-callback',host:'oauth.vk.com',redirect:'https://oauth.vk.com/blank.html'})
 ,probe(null,{name:'legacy-code-default-blank-callback',host:'oauth.vk.com',redirect:'https://oauth.vk.com/blank.html'})
]):process.env.VK_SCOPE_PHASE==='registered-entry'?await Promise.all([
 probe('wall',{name:'registered-miniapp-com',host:'id.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/'}),
 probe(null,{name:'registered-miniapp-default-com',host:'id.vk.com',redirect:'https://api.vputipoputka.ru/vk-miniapp/'}),
 probe('wall',{name:'registered-miniapp-sdk-ru',host:'id.vk.ru',redirect:'https://api.vputipoputka.ru/vk-miniapp/',sdk:true}),
 probe('wall',{name:'main-miniapp-control',host:'id.vk.com',redirect:'https://vputipoputka.ru/vk-miniapp/'}),
 probe('wall',{name:'current-callback-control',host:'id.vk.com'})
]):process.env.VK_SCOPE_PHASE==='entry'?await Promise.all([
 probe('wall',{name:'current-com',host:'id.vk.com'}),probe('wall',{name:'current-ru',host:'id.vk.ru'}),
 probe('wall',{name:'sdk-com',host:'id.vk.com',sdk:true}),probe('wall',{name:'sdk-ru',host:'id.vk.ru',sdk:true}),
 probe(null,{name:'sdk-default-ru',host:'id.vk.ru',sdk:true}),probe('vkid.personal_info wall',{name:'sdk-personal-wall-ru',host:'id.vk.ru',sdk:true})
]):await Promise.all(scopes.map(scope=>probe(scope)));
for(const result of results)console.log('VK_PUBLIC_OAUTH_PROBE',JSON.stringify(result));
