import {createHmac,timingSafeEqual,randomBytes,randomUUID} from 'node:crypto';
import {VK_USER_DISCLOSURE_VERSION,verifyVkUserLaunch} from './vk-user-launch.mjs';
import {vkGroupProfilesEnabled,findVkGroupProfile,activateVkGroupProfile} from './vk-membership.mjs';

export function verifyLaunch(provider,raw,env,now){
 if(provider==='vk')return verifyVkUserLaunch(raw,env,now);
 const token=provider==='telegram'?env.TELEGRAM_BOT_TOKEN:provider==='max'?env.MAX_BOT_TOKEN:null;
 if(!token||typeof raw!=='string'||raw.length>16384)return null;
 const fields=new URLSearchParams(raw),signature=fields.get('hash');
 if(!/^[a-f0-9]{64}$/.test(signature)||new Set(fields.keys()).size!==fields.size)return null;
 fields.delete('hash');
 fields.sort();
 const lines=[];
 for(const [k,v] of fields){
  if(!/^[A-Za-z0-9_]+$/.test(k)||/[\r\n]/.test(v))return null;
  lines.push(k+'='+v);
 }
 const key=createHmac('sha256','WebAppData').update(token).digest();
 const mac=createHmac('sha256',key).update(lines.join('\n')).digest();
 if(!timingSafeEqual(mac,Buffer.from(signature,'hex')))return null;
 const age=now-Number(fields.get('auth_date'))*1000;
 if(!Number.isFinite(age)||age< -30000||age>300000)return null;
 let user;
 try{user=JSON.parse(fields.get('user'))}catch{return null}
 if(!Number.isSafeInteger(user?.id)||user.id<=0||user.is_bot)return null;
 const name=[user.first_name,user.last_name].filter(x=>typeof x==='string').join(' ').trim().slice(0,60);
 return {external:String(user.id),name:name||'Попутчик',signature};
}

export function createMiniAuth({db,get,run,tx,clock,fail,unavailable,byEmail,hash,policy,accountLinks=null,env=process.env}){
 db.exec(`CREATE TABLE IF NOT EXISTS mini_accounts(
 provider TEXT NOT NULL, external TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(provider,external), UNIQUE(provider,user_id));
 CREATE TABLE IF NOT EXISTS mini_used(signature TEXT PRIMARY KEY, expires INTEGER NOT NULL);`);
 const membership={get,run,clock,env};
 const vkDisclosure=vkGroupProfilesEnabled(env)?'vk-user-auth-v2':VK_USER_DISCLOSURE_VERSION;
 return async (data,sessionActor=null)=>{
  const {provider,action}=data;
  const launch=verifyLaunch(provider,data.initData,env,clock());
  const deny=()=>{throw fail('Откройте мини-приложение заново или войдите через сайт.',401)};
  if(!launch)deny();
  const {external,name,signature}=launch;
  // Do not infer identity or merge profiles from VK names, group joins or email hints.
  if(provider==='vk'&&!['check','create','link','linkCurrent','linkCode'].includes(action))deny();
  if(provider==='vk'&&action!=='check'&&data.vkDisclosureVersion!==vkDisclosure)deny();
  if(provider==='vk'&&action==='create'&&(data.termsAccepted!==true||data.termsVersion!==policy()))deny();
  if(action==='linkCode'&&(!accountLinks?.targetEnabled(provider)||data.linkConfirmed!==true))deny();
  let existing;
  if(provider==='vk'&&action==='linkCurrent'){
   if(data.linkConfirmed!==true||sessionActor?.role!=='user')deny();
   existing=sessionActor;
  }
  if(action==='link'){
   if(provider==='vk'&&data.linkConfirmed!==true)deny();
   const login=String(data.login||'').trim().toLowerCase();
   if(typeof data.password!=='string'||data.password.length>128)deny();
   existing=login.includes('@')?byEmail(login):get('SELECT * FROM users WHERE username=?',login);
   const proof=await hash(data.password,existing?.salt||'no-user-salt');
   if(!existing||existing.role!=='user'||existing.hash!==proof)deny();
  }
  return tx(()=>{
   run('DELETE FROM mini_used WHERE expires<=?',clock());
   if(get('SELECT 1 FROM mini_used WHERE signature=?',signature))deny();
   const linked=get('SELECT user_id FROM mini_accounts WHERE provider=? AND external=?',provider,external);
   const chat=provider==='telegram'&&get("SELECT user_id FROM bot_identities WHERE platform='telegram' AND external_id=? AND active=1",external);
   if(chat?.user_id&&linked&&chat.user_id!==linked.user_id)deny();
   let id=linked?.user_id||chat?.user_id;
   const groupProfile=provider==='vk'?findVkGroupProfile(membership,external):null;
   if(!id&&action==='check')return groupProfile&&!groupProfile.activated_at?{chooseAccount:true,groupProfile:true}:null;
   if(action==='linkCode'){
    if(id)throw fail('Этот аккаунт уже привязан. Автоматически объединять два аккаунта нельзя.',409);
    id=accountLinks.consume(data.linkCode,provider);
   }else if(existing){
    if(id&&id!==existing.id)deny();
    id=existing.id;
    if(get('SELECT hash FROM users WHERE id=?',id)?.hash!==existing.hash)deny();
   }else if(!id){
    if(action!=='create'||data.termsAccepted!==true)deny();
    id=groupProfile&&!groupProfile.activated_at?groupProfile.profile_id:randomUUID();
    if(unavailable(id)||get('SELECT 1 FROM users WHERE id=?',id))deny();
    run("INSERT INTO users(id,username,salt,hash,name,role,created) VALUES(?,?,?,?,?,'user',?)",id,'mini_'+randomBytes(12).toString('hex'),randomBytes(20).toString('hex'),randomBytes(64).toString('hex'),name,clock());
    run('INSERT INTO privacy_consents VALUES(?,?,?,?,?)',id,'terms',policy(),1,clock());
   }
   const user=get('SELECT * FROM users WHERE id=?',id);
   if(user?.role!=='user'||user.blocked_at!=null||unavailable(id))deny();
   if(!linked&&!chat?.user_id){
    if(get('SELECT 1 FROM mini_accounts WHERE provider=? AND user_id=?',provider,id))deny();
    run('INSERT INTO mini_accounts VALUES(?,?,?)',provider,external,id);
    if(provider==='vk')run('INSERT INTO privacy_consents VALUES(?,?,?,?,?) ON CONFLICT(user_id,category) DO UPDATE SET version=excluded.version,granted=excluded.granted,updated_at=excluded.updated_at',id,'vk_auth',vkDisclosure,1,clock());
   }
   if(provider==='vk'&&groupProfile)activateVkGroupProfile(membership,external,id);
   run('INSERT INTO mini_used VALUES(?,?)',signature,clock()+360000);
   return user;
  });
 };
}
