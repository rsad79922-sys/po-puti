import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {VK_USER_APP_ID} from './vk-user-launch.mjs';
const base='/vkid-web/',provider='vkid_web',disclosure='vkid-web-auth-v1',
 host='https://id.vk.com',scope='vkid.personal_info',cookieName='poputi_vkid_flow_v1',ttl=300000;
const random=()=>randomBytes(32).toString('base64url');
const digest=value=>createHash('sha256').update(value).digest('base64url');
const equal=(a,b)=>{
 if(typeof a!=='string'||typeof b!=='string')return false;
 const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);
};
const bounded=(value,max=4096)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x20\x7f]/.test(value);
const idOf=value=>{
 if(typeof value==='number'&&!Number.isSafeInteger(value))return null;
 const id=typeof value==='string'||typeof value==='number'?String(value):'';
 return /^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n?id:null;
};
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function configuredEnv(env){
 const client=String(env.VKID_WEB_CLIENT_ID||''),origin=env.PUBLIC_ORIGIN;
 try{
  const url=new URL(origin);
  if(env.VKID_WEB_AUTH_ENABLED!=='true'||!/^\d{1,20}$/.test(client)||client===VK_USER_APP_ID||client===String(env.VK_MINIAPP_ID)||
   url.protocol!=='https:'||url.origin!==origin||env.VKID_WEB_REDIRECT_URI!==origin+base+'callback')return null;
  // The existing Web VK ID client may be reused only after explicit verification opt-in.
  // Callback, state, PKCE and identity are separate from publication OAuth.
  const reuse=client==='54973446';
  if(reuse&&env.VKID_WEB_ALLOW_SHARED_CLIENT!=='true')return null;
  if(client===String(env.VK_OAUTH_CLIENT_ID)&&!reuse)return null;
  return {client,origin,redirect:env.VKID_WEB_REDIRECT_URI};
 }catch{return null;}
}
// Official VKCOM/vkid-web-sdk src/auth/auth.ts: exchangeCode and userInfo.
// Fixed official endpoints, no environment endpoint override, no wall/email/phone permission.
export function createVkIdWeb({env=process.env,get,run,tx,clock=Date.now,fail,unavailable,
 byEmail,hash,policy,actorOf,logIn,fetchImpl=fetch}={}){
 const config=configuredEnv(env),flows=new Map();
 const deny=(status=401)=>{throw fail('Не удалось подтвердить вход через VK ID. Начните заново.',status)};
 const clean=()=>{for(const [key,value]of flows)if(value.expires<=clock())flows.delete(key)};
 const flowCookie=(value,max=ttl/1000)=>cookieName+'='+value+'; Path='+base+'; HttpOnly; Secure; SameSite=Lax; Max-Age='+max;
 const fromCookie=req=>{
  const values=String(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(cookieName+'='));
  if(values.length!==1)return null;
  const token=values[0].slice(cookieName.length+1);
  return /^[\w-]{43}$/.test(token)?digest(token):null;
 };
 function headers(res){res.setHeader('cache-control','no-store');res.setHeader('referrer-policy','no-referrer');res.setHeader('x-frame-options','DENY');res.setHeader('content-security-policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'");}
 function redirect(res,target){res.statusCode=303;res.setHeader('location',target);res.end()}
 function saveFlow(res,value){
  clean();if(flows.size>=256)deny(429);
  const nonce=random();flows.set(digest(nonce),{...value,expires:clock()+ttl});res.setHeader('set-cookie',flowCookie(nonce));
 }
 function getFlow(req,stage){
  clean();const key=fromCookie(req),flow=key&&flows.get(key);
  if(!flow||flow.stage!==stage)deny();
  return {key,flow};
 }
 function linked(id){return get('SELECT user_id FROM mini_accounts WHERE provider=? AND external=?',provider,id)}
 function validUser(id){const user=get('SELECT * FROM users WHERE id=?',id);if(user?.role!=='user'||user.blocked_at!=null||unavailable(id))deny();return user}
 async function providerPost(path,query,body){
  const url=new URL(host+path);url.search=new URLSearchParams(query);
  let response,data;
  try{
   response=await fetchImpl(url,{method:'POST',body:new URLSearchParams(body),redirect:'error',signal:AbortSignal.timeout(10000),headers:{accept:'application/json'}});
   if(!response.ok)deny(502);
   const raw=await response.text();if(raw.length>65536)deny(502);data=JSON.parse(raw);
  }catch{deny(502)}
  if(!data||typeof data!=='object'||data.error)deny(502);
  return data;
 }
 function start(req,res){
  clean();const previous=fromCookie(req);if(previous)flows.delete(previous);
  const current=actorOf(req);if(current?.role==='admin')deny(403);
  const state=random(),verifier=random();
  saveFlow(res,{stage:'oauth',state,verifier,initiatorId:current?.id||null});
  const url=new URL(host+'/authorize');url.search=new URLSearchParams({client_id:config.client,redirect_uri:config.redirect,response_type:'code',scope,state,code_challenge:digest(verifier),code_challenge_method:'S256',provider:'vkid'});
  redirect(res,url.href);
 }
 async function callback(req,res,url){
  const {key,flow}=getFlow(req,'oauth');flows.delete(key);res.setHeader('set-cookie',flowCookie('',0));
  const fields=url.searchParams;
  if(new Set(fields.keys()).size!==fields.size||fields.has('error')||!equal(fields.get('state'),flow.state)||
    !bounded(fields.get('code'))||!bounded(fields.get('device_id'),1024))deny();
  const tokens=await providerPost('/oauth2/auth',{grant_type:'authorization_code',redirect_uri:config.redirect,
   client_id:config.client,code_verifier:flow.verifier,state:flow.state,device_id:fields.get('device_id')},{code:fields.get('code')});
  const tokenId=idOf(tokens.user_id),granted=typeof tokens.scope==='string'?tokens.scope.trim().split(/\s+/):[];
  if(!equal(tokens.state,flow.state)||!tokenId||!bounded(tokens.access_token,8192)||typeof tokens.token_type!=='string'||
   tokens.token_type.toLowerCase()!=='bearer'||!Number.isFinite(tokens.expires_in)||tokens.expires_in<=0||
   !granted.includes(scope)||granted.some(v=>v!==scope))deny(502);
  const profile=await providerPost('/oauth2/user_info',{client_id:config.client},{access_token:tokens.access_token});
  if(idOf(profile.user?.user_id)!==tokenId)deny(502);
  // Only verified ID survives the exchange. No access/refresh/ID tokens are persisted.
  saveFlow(res,{stage:'complete',external:tokenId,initiatorId:flow.initiatorId});redirect(res,base+'finish');
 }
 function page(req,res){
  const {flow}=getFlow(req,'complete'),current=actorOf(req),mapping=linked(flow.external);
  // SameSite=Strict PWA cookie may be withheld on the redirect chain from VK.
  // Show the intended link choice based on the authenticated start, but the
  // actual binding always rechecks the live session on the same-origin POST.
  if(current?.role==='admin'||flow.initiatorId&&current&&flow.initiatorId!==current.id||
   mapping&&(current?.id||flow.initiatorId)&&mapping.user_id!==(current?.id||flow.initiatorId))deny(409);
  const mode=mapping?'login':current||flow.initiatorId?'linkCurrent':'choose';
  const consent='<label><input type="checkbox" name="consent" required> Подтверждаю обработку данных входа VK ID, описанную выше</label>';
  const terms='<label><input type="checkbox" name="terms" required> Принимаю <a href="/privacy.html" target="_blank" rel="noopener noreferrer">условия обработки данных «По пути»</a></label>';
  const html=mode==='choose'?`<form data-action="create">${consent}${terms}<button>Создать профиль</button></form><hr><h2>Уже есть профиль?</h2><p>Если вы вошли через MAX или Telegram без пароля, сначала подтвердите почту и задайте пароль в существующем профиле. Не создавайте второй профиль.</p><form data-action="linkPassword"><label>Электронная почта или логин<input name="login" required autocomplete="username"></label><label>Пароль<input type="password" name="password" required autocomplete="current-password"></label>${consent}<button>Войти и привязать VK ID</button></form>`:mode==='linkCurrent'?`<p>Вы уже вошли в профиль «По пути». Привязка будет выполнена только после подтверждения.</p><form data-action="linkCurrent">${consent}<button>Привязать VK ID к текущему профилю</button></form>`:'<form data-action="login"><button>Войти в мой профиль</button></form>';
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>По пути — вход VK ID</title><style>body{font:17px/1.5 system-ui;color:#162945;max-width:520px;margin:32px auto;padding:20px}form,label{display:grid;gap:12px;margin:12px 0}label:has(input[type=checkbox]){display:flex}button,input{font:inherit;padding:12px}button{background:#087cff;color:white;border:0;border-radius:10px;cursor:pointer}a{color:#075bb9}</style><main data-policy="${escape(policy())}" data-disclosure="${disclosure}"><h1>По пути · VK ID</h1><p>Мы проверяем авторизацию VK ID и сохраняем только подтверждённый идентификатор для связи с вашим профилем. Имя, почта, телефон и токены VK не сохраняются; права публикации и рассылки не запрашиваются. Запрос отзыва или удаления можно направить по контактам в <a href="/privacy.html" target="_blank" rel="noopener noreferrer">политике конфиденциальности</a>.</p>${html}<p id="status" role="status"></p><a href="/#/login">Отмена</a></main><script defer src="${base}client.js"></script></html>`);
 }
 async function complete(req,res,{readBody,send}){
  if(req.headers.origin!==config.origin||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')deny(403);
  if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))deny(415);
  if(req.headers['x-po-puti-session']!=='cookie')deny(400);
  const {key,flow}=getFlow(req,'complete'),data=await readBody(req),current=actorOf(req);
  if(!data||typeof data!=='object'||current?.role==='admin'||flow.initiatorId&&flow.initiatorId!==current?.id||!['login','create','linkCurrent','linkPassword'].includes(data.action))deny();
  if(data.action!=='login'&&(data.consent!==true||data.disclosureVersion!==disclosure))deny();
  let proved;
  if(data.action==='linkPassword'){
   if(current||typeof data.password!=='string'||data.password.length>128||typeof data.login!=='string'||data.login.length>254)deny();
   const login=data.login.trim().toLowerCase();
   proved=login.includes('@')?byEmail(login):get('SELECT * FROM users WHERE username=?',login);
   const proof=await hash(data.password,proved?.salt||'no-user-salt');
   if(!proved||proved.role!=='user'||!equal(proved.hash,proof))deny();
  }
  const user=tx(()=>{
   if(flows.get(key)!==flow||flow.expires<=clock())deny();
   const mapping=linked(flow.external);let id=mapping?.user_id;
   const freshActor=actorOf(req);
   if(freshActor?.role==='admin'||freshActor?.id!==current?.id||id&&freshActor&&id!==freshActor.id)deny();
   if(data.action==='login'){if(!id)deny();}
   else {
    if(id)deny(409);
    if(data.action==='linkCurrent'){if(!freshActor)deny();id=freshActor.id;}
    else if(data.action==='linkPassword'){if(freshActor||get('SELECT hash FROM users WHERE id=?',proved.id)?.hash!==proved.hash)deny();id=proved.id;}
    else {
     if(freshActor||data.termsAccepted!==true||data.termsVersion!==policy())deny();
     id=randomUUID();run("INSERT INTO users(id,username,salt,hash,name,role,created) VALUES(?,?,?,?,?,'user',?)",id,'mini_'+randomBytes(12).toString('hex'),randomBytes(20).toString('hex'),randomBytes(64).toString('hex'),'Попутчик VK ID',clock());
     run('INSERT INTO privacy_consents VALUES(?,?,?,?,?)',id,'terms',policy(),1,clock());
    }
    validUser(id);
    if(get('SELECT 1 FROM mini_accounts WHERE provider=? AND user_id=?',provider,id))deny(409);
    run('INSERT INTO mini_accounts VALUES(?,?,?)',provider,flow.external,id);
    run('INSERT INTO privacy_consents VALUES(?,?,?,?,?) ON CONFLICT(user_id,category) DO UPDATE SET version=excluded.version,granted=excluded.granted,updated_at=excluded.updated_at',id,'vkid_web_auth',disclosure,1,clock());
   }
   return validUser(id);
  });
  flows.delete(key);
  const logged=logIn(user,req,res);
  const session=res.getHeader('set-cookie');
  res.setHeader('set-cookie',[flowCookie('',0),...(Array.isArray(session)?session:session?[session]:[])]);
  // Browser receives no token, only normal first-party HttpOnly session cookie.
  send(res,{user:logged.user});
 }
 async function handle(req,res,url,ctx){
  if(!url.pathname.startsWith(base))return false;
  headers(res);
  if(!config)deny(404);
  ctx.rate();
  if(req.method==='GET'&&url.pathname===base+'start'){start(req,res);return true;}
  if(req.method==='GET'&&url.pathname===base+'callback'){await callback(req,res,url);return true;}
  if(req.method==='GET'&&url.pathname===base+'finish'){page(req,res);return true;}
  if(req.method==='GET'&&url.pathname===base+'client.js'){res.setHeader('content-type','text/javascript; charset=utf-8');res.end(await readFile(new URL('./vkid-web-client.js',import.meta.url)));return true;}
  if(req.method==='POST'&&url.pathname===base+'finish'){await complete(req,res,ctx);return true;}
  deny(404);
 }
 return {configured:!!config,handle};
}
