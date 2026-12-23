import {createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual} from 'node:crypto';
import nodemailer from 'nodemailer';

const ttl=600_000, resend=60_000, maxAttempts=5;
const emailPattern=/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
export function normalizeEmail(input){
 if(typeof input!=='string')return null;
 const value=input.trim().toLowerCase(), [local]=value.split('@');
 return value.length<=254&&local.length<=64&&!local.startsWith('.')&&!local.endsWith('.')&&!local.includes('..')&&emailPattern.test(value)?value:null;
}

export function migrateEmail(db){
 db.exec(`
 CREATE TABLE IF NOT EXISTS verified_emails(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,email TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS email_challenges(
  id TEXT PRIMARY KEY, purpose TEXT NOT NULL, email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL DEFAULT '',
  payload TEXT, proof TEXT NOT NULL, expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, deliveries INTEGER NOT NULL DEFAULT 1, sent_at INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS ix_email_challenges_expires ON email_challenges(expires);
 CREATE INDEX IF NOT EXISTS ix_email_challenges_email ON email_challenges(email,sent_at);
 CREATE INDEX IF NOT EXISTS ix_email_challenges_user ON email_challenges(user_id);
 `);
}

export function smtpMailer(env=process.env){
 if(env.EMAIL_AUTH_ENABLED!=='1'&&!(env.PUBLIC_ORIGIN==='https://vputipoputka.ru'&&env.EMAIL_AUTH_ENABLED===undefined))return null;
 const {SMTP_HOST:host,SMTP_USER:user,SMTP_PASSWORD:pass,SMTP_FROM:from='rekor@inbox.ru',EMAIL_AUTH_SECRET:secret}=env;
 const port=Number(env.SMTP_PORT||465);
 const secure=env.SMTP_SECURE==='1'||(env.SMTP_SECURE!=='0'&&port===465);
 if(!host||!user||!pass||!normalizeEmail(from)||!secret||secret.length<32||!Number.isInteger(port)||port<1||port>65535){
  console.warn('[email-auth] Disabled: incomplete SMTP or code-secret configuration');
  return null;
 }
 const mail=nodemailer.createTransport({host,port,secure,requireTLS:!secure,auth:{user,pass},connectionTimeout:3000,greetingTimeout:3000,socketTimeout:5000,disableFileAccess:true,disableUrlAccess:true});
 return {secret, async send(email,code,purpose){
  const title={register:'Подтверждение регистрации',bind:'Подтверждение адреса',reset:'Восстановление пароля'}[purpose];
  await mail.sendMail({from:{name:'По пути',address:from},to:{address:email},subject:title+' · По пути',text:title+' в приложении «По пути».\n\nВаш код: '+code+'\n\nКод действует 10 минут. Никому его не сообщайте. Если вы ничего не запрашивали, проигнорируйте письмо.'});
 }};
}

export function createEmailAuth(db,{needsInitialPassword=()=>false,mailer, hash, validPassword, jsonError, isUnavailable, policyVersion, clock=Date.now}){
 const get=(sql,...p)=>db.prepare(sql).get(...p),run=(sql,...p)=>db.prepare(sql).run(...p);
 const atomic=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}};
 const proof=(id,code)=>createHmac('sha256',mailer.secret).update('code:'+id+':'+code).digest('hex');
 const fingerprint=user=>user?createHmac('sha256',mailer.secret).update('password:'+user.id+':'+user.salt+':'+user.hash).digest('hex'):'';
 const getUser=id=>get("SELECT * FROM users WHERE id=? AND role='user' AND blocked_at IS NULL",id);
 const available=id=>{const user=getUser(id);return user&&!isUnavailable(id)?user:null};
 const emailOf=id=>get('SELECT email FROM verified_emails WHERE user_id=?',id)?.email||'';
 const byEmail=email=>get("SELECT u.* FROM verified_emails e JOIN users u ON u.id=e.user_id WHERE e.email=? AND u.role='user'",email);
 const lookup=id=>get('SELECT * FROM email_challenges WHERE id=?',typeof id==='string'&&id.length===36?id:'');
 const digest=(pass,salt)=>hash(pass,salt);
 const consume=id=>run('DELETE FROM email_challenges WHERE id=?',id);
 const prune=()=>run('DELETE FROM email_challenges WHERE expires<=?',clock());
 const badCode=()=>jsonError('Неверный или просроченный код. Запросите новый при необходимости.');
 const entryEmail=value=>{const email=normalizeEmail(value);if(!email)throw jsonError('Введите корректную электронную почту');return email};
 const matched=(a,b)=>a&&b&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
 const passwordMatches=async (user,pass)=>validPassword(pass)&&matched(user.hash,await digest(pass,user.salt));
 const nextCode=id=>{const code=String(randomInt(1_000_000)).padStart(6,'0');return {code,mac:proof(id,code)}};
 let inFlight=0,sendTimes=[];
 async function send(email,code,purpose,id,reportFailure=false){
  let started=false;
  try{
   sendTimes=sendTimes.filter(time=>time>clock()-3600_000);
   if(inFlight>=4||sendTimes.length>=45)throw Object.assign(Error('Mail budget'),{code:'MAIL_BUDGET'});
   inFlight++;started=true;sendTimes.push(clock());
   await mailer.send(email,code,purpose);
  }
  catch(error){
   // No addresses, codes, SMTP credentials or raw provider errors in logs.
   const kind=['EAUTH','ECONNECTION','ETIMEDOUT','ESOCKET','EENVELOPE','EMESSAGE','MAIL_BUDGET'].includes(error?.code)?error.code:'OTHER';
   console.warn('[email-auth] delivery failed',purpose,kind);
   run('UPDATE email_challenges SET attempts=?,payload=NULL WHERE id=? AND proof=?',maxAttempts,id,proof(id,code));
   if(purpose!=='reset'||reportFailure)throw jsonError('Письмо пока не удалось отправить. Повторите через минуту.',503);
  }finally{if(started)inFlight--;}
 }
 async function start(purpose,data,actor){
  const ownReset=purpose==='reset'&&!!actor;
  if(ownReset&&!emailOf(actor.id))throw jsonError('Сначала привяжите и подтвердите почту в профиле.',409);
  const email=entryEmail(ownReset?emailOf(actor.id):data.email), t=clock();
  if(ownReset&&data.email&&normalizeEmail(data.email)!==email)throw jsonError('Можно восстановить только пароль своего аккаунта.',403);
  prune();
  const fake={challengeId:randomUUID()};
  const latest=get('SELECT max(sent_at) AS time FROM email_challenges WHERE email=?',email)?.time;
  if(latest!==null&&latest!==undefined&&t-latest<resend){
   if(purpose==='reset'&&!ownReset)return fake;
   throw jsonError('Новый код можно запросить через минуту.',429);
  }
  let user=null,payload=null;
  if(purpose==='register'){
   if(!validPassword(data.password)||data.password!==data.confirmPassword)throw jsonError('Пароли должны совпадать и содержать от 8 до 128 символов.');
   if(data.termsAccepted!==true)throw jsonError('Подтвердите согласие с условиями обработки данных.');
   const name=typeof data.name==='string'?data.name.trim():'', phone=typeof data.phone==='string'?data.phone.trim():'';
   if(!name||name.length>60||!/^[+\d ()-]{7,25}$/.test(phone)||phone.replace(/\D/g,'').length<7||phone.replace(/\D/g,'').length>15)throw jsonError('Укажите имя и корректный номер телефона.');
   if(get('SELECT 1 FROM verified_emails WHERE email=?',email))return fake;
   const salt=randomBytes(20).toString('hex');
   payload=JSON.stringify({name,phone,salt,hash:await digest(data.password,salt),policy:policyVersion()});
  }else if(purpose==='bind'){
   user=available(actor?.id);
   if(needsInitialPassword(user)){
    if(!validPassword(data.password)||data.password!==data.confirmPassword)throw jsonError('Введите новый пароль дважды.');
    const salt=randomBytes(20).toString('hex');
    payload=JSON.stringify({salt,hash:await digest(data.password,salt)});
   }else if(!user||!await passwordMatches(user,data.password)||available(user.id)?.hash!==user.hash)throw jsonError('Введите текущий пароль обычного аккаунта',403);
   if(get('SELECT 1 FROM verified_emails WHERE email=?',email))throw jsonError('Этот адрес нельзя привязать',409);
  }else{
   const candidate=byEmail(email);
   user=candidate&&available(candidate.id);
   if(!user||ownReset&&user.id!==actor.id){if(ownReset)throw jsonError('Восстановление недоступно.',403);return fake;}
  }
  const id=fake.challengeId,{code,mac}=nextCode(id);
  const added=atomic(()=>{
   if(get('SELECT 1 FROM email_challenges WHERE email=? AND sent_at>?',email,t-resend))return false;
   // For password reset retain just one challenge per account; issuing a code never logs in.
   if(purpose==='reset')run("DELETE FROM email_challenges WHERE user_id=? AND purpose='reset'",user.id);
   run('INSERT INTO email_challenges(id,purpose,email,user_id,fingerprint,payload,proof,expires,sent_at) VALUES(?,?,?,?,?,?,?,?,?)',id,purpose,email,user?.id??null,fingerprint(user),payload,mac,t+ttl,t);
   return true;
  });
  if(!added){if(purpose==='reset'&&!ownReset)return fake;throw jsonError('Новый код можно запросить через минуту.',429)}
  if(purpose==='reset'&&!ownReset)void send(email,code,purpose,id).catch(()=>{});
  else await send(email,code,purpose,id,ownReset);
  return fake;
 }
 async function renew(purpose,data,actor){
  const ownReset=purpose==='reset'&&!!actor, t=clock();
  const prepared=atomic(()=>{
   const row=lookup(data.challengeId);
   if(!row||row.purpose!==purpose||row.expires<=t||((purpose==='bind'||actor&&purpose==='reset')&&row.user_id!==actor?.id))return null;
   if(row.user_id&&fingerprint(available(row.user_id))!==row.fingerprint)return null;
   if(purpose==='register'&&!row.payload)return null;
   if(row.deliveries>=3||get('SELECT 1 FROM email_challenges WHERE email=? AND sent_at>?',row.email,t-resend)){
    if(purpose==='reset'&&!ownReset)return null;
    throw jsonError('Повторная отправка пока недоступна.',429);
   }
   const {code,mac}=nextCode(row.id);
   // Attempts are cumulative for this challenge. Resending only replaces the code.
   if(row.attempts>=maxAttempts)return null;
   run('UPDATE email_challenges SET proof=?,expires=?,sent_at=?,deliveries=deliveries+1 WHERE id=?',mac,t+ttl,t,row.id);
   return {row,code};
  });
  if(prepared&&purpose==='reset'&&!ownReset)void send(prepared.row.email,prepared.code,purpose,prepared.row.id).catch(()=>{});
  else if(prepared)await send(prepared.row.email,prepared.code,purpose,prepared.row.id,ownReset);
  else if(purpose!=='reset'||ownReset)throw badCode();
  return {ok:true};
 }
 async function finish(purpose,data,actor){
  const t=clock(), id=data.challengeId;
  // Charge an attempt before comparing a proof; no async work inside a transaction.
  const row=atomic(()=>{
   const r=lookup(id);
   if(!r||r.purpose!==purpose||r.expires<=t||r.attempts>=maxAttempts||((purpose==='bind'||actor&&purpose==='reset')&&r.user_id!==actor?.id))return null;
   run('UPDATE email_challenges SET attempts=attempts+1 WHERE id=?',r.id);
   return r;
  });
  if(!row||typeof data.code!=='string'||!/^\d{6}$/.test(data.code)||!matched(row.proof,proof(row.id,data.code)))throw badCode();
  let newPassword;
  if(purpose==='reset'){
   if(!validPassword(data.password)||data.password!==data.confirmPassword)throw jsonError('Пароли должны совпадать и содержать от 8 до 128 символов.');
   const salt=randomBytes(20).toString('hex');
   newPassword={salt,hash:await digest(data.password,salt)};
  }
  return atomic(()=>{
   const fresh=lookup(row.id);
   if(!fresh||fresh.expires<=clock()||fresh.proof!==row.proof||fresh.attempts>maxAttempts)throw badCode();
   if(purpose==='register'){
    if(!row.payload||get('SELECT 1 FROM verified_emails WHERE email=?',row.email))throw badCode();
    const p=JSON.parse(row.payload);
    if(p.policy!==policyVersion())throw jsonError('Условия обновились. Начните регистрацию заново.');
    const userId=randomUUID(), username='email_'+userId.replaceAll('-','').slice(0,24);
    run('INSERT INTO users(id,username,salt,hash,name,phone,role,created) VALUES(?,?,?,?,?,?,?,?)',userId,username,p.salt,p.hash,p.name,p.phone,'user',clock());
    run('INSERT INTO verified_emails(user_id,email) VALUES(?,?)',userId,row.email);
    run('INSERT INTO privacy_consents VALUES(?,?,?,?,?)',userId,'terms',p.policy,1,clock());
    consume(row.id);
    // The client signs in separately; the verification response never creates a session.
    return {ok:true};
   }
   const user=available(row.user_id);
   if(!user||fingerprint(user)!==row.fingerprint)throw badCode();
   if(purpose==='bind'){
    if(get('SELECT 1 FROM verified_emails WHERE email=? AND user_id<>?',row.email,user.id))throw jsonError('Этот адрес нельзя привязать',409);
    if(row.payload){
     if(!needsInitialPassword(user))throw badCode();
     const initial=JSON.parse(row.payload);
     run('UPDATE users SET salt=?,hash=? WHERE id=?',initial.salt,initial.hash,user.id);
    }
    run('INSERT INTO verified_emails(user_id,email) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email',user.id,row.email);
   }else{
    if(emailOf(user.id)!==row.email)throw badCode();
    run('UPDATE users SET salt=?,hash=? WHERE id=?',newPassword.salt,newPassword.hash,user.id);
    run('DELETE FROM session_mfa WHERE token_hash IN (SELECT token_hash FROM sessions WHERE user_id=?)',user.id);
    run('DELETE FROM sessions WHERE user_id=?',user.id);
   }
   run('DELETE FROM email_challenges WHERE user_id=?',user.id);
   return {ok:true};
  });
 }
 return {enabled:!!mailer,byEmail,emailOf,prune,async request(purpose,action,data,actor){
  if(!mailer)throw jsonError('Вход по электронной почте пока не включён.',503);
  if(purpose==='bind'&&!actor)throw jsonError('Необходим вход в аккаунт',401);
  return action==='start'?start(purpose,data,actor):action==='resend'?renew(purpose,data,actor):finish(purpose,data,actor);
 }};
}
