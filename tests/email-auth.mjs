import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {isolatedServer} from './helpers/server.mjs';
import {mailSink} from './helpers/smtp.mjs';
import {createEmailAuth,migrateEmail,normalizeEmail} from '../server/email-auth.mjs';

const mail=await mailSink(),app=await isolatedServer(mail.env);
const db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));
const password='private-test-pass', newPassword='another-test-pass';
async function req(path,data,token,headers={}){
 const res=await fetch(app.base+'/api'+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...headers},body:data===undefined?undefined:JSON.stringify(data)});
 return {status:res.status,json:await res.json(),cookie:res.headers.get('set-cookie')};
}
const auth=(purpose,action,data,token)=>req('/email-auth/'+purpose+'/'+action,data,token);
const signup=(email)=>({email,name:'Тестовый участник',phone:'+7 900 000 00 01',termsAccepted:true,password,confirmPassword:password});
try{
 assert.equal((await req('/email-auth/config')).json.emailAuth,true);
 assert.equal((await req('/register',{username:'new_legacy',password})).status,409);
 assert.equal((await auth('register','start',{...signup('invalid@example.test'),termsAccepted:false})).status,400);
 assert.equal((await auth('register','start',{...signup('invalid@example.test'),confirmPassword:'wrong'})).status,400);
 const started=await auth('register','start',signup('  Test@Example.TEST  '));
 assert.equal(started.status,200);assert.equal(started.cookie,null);
 assert.equal(mail.messages[0].to,'test@example.test');assert(!mail.messages[0].body.includes(password));
 assert.equal((await req('/login',{email:'test@example.test',password})).status,401);
 const code=await mail.code(0), different=code==='000000'?'111111':'000000';
 const challengeId=started.json.challengeId;
 assert.equal((await auth('register','resend',{challengeId})).status,429);
 assert.equal((await auth('register','finish',{challengeId,code:different})).status,400);
 assert.equal((await auth('register','finish',{challengeId,code})).status,200);
 assert.equal((await auth('register','finish',{challengeId,code})).status,400);
 const login=await req('/login',{email:'TEST@example.test',password});
 assert.equal(login.status,200);const userId=login.json.user.id,token=login.json.token;
 assert.equal((await req('/email-auth/account',undefined,token)).json.email,'test@example.test');
 assert.equal((await req('/email-auth/account')).status,401);
 assert(!(JSON.stringify((await req('/state',undefined,token)).json).includes('test@example.test')),'email is not in ordinary shared state');
 const cookieLogin=await req('/login',{email:'test@example.test',password},null,{'x-po-puti-session':'cookie'});
 assert.equal(cookieLogin.status,200);assert.match(cookieLogin.cookie,/HttpOnly/);assert(!cookieLogin.json.token);
 const unknown=await auth('reset','start',{email:'unknown@example.test'});
 const reset=await auth('reset','start',{email:'test@example.test'});
 assert.equal(unknown.status,reset.status);assert.deepEqual(Object.keys(unknown.json),Object.keys(reset.json));
 const resetCode=await mail.code(1);
 const finish=await auth('reset','finish',{challengeId:reset.json.challengeId,code:resetCode,password:newPassword,confirmPassword:newPassword});
 assert.equal(finish.status,200);assert.equal((await req('/state',undefined,token)).status,401);
 assert.equal((await req('/login',{email:'test@example.test',password})).status,401);
 assert.equal((await req('/login',{email:'test@example.test',password:newPassword})).json.user.id,userId);
 // Simulate an existing legacy account without rewriting related records.
 db.prepare('DELETE FROM verified_emails WHERE user_id=?').run(userId);
 db.prepare("UPDATE users SET username='old_login' WHERE id=?").run(userId);
 db.prepare("INSERT INTO rides(id,driver_id,origin,destination,date,time,seats,car,created) VALUES('preserved-ride',?,'Уфа','Стерлитамак','2028-01-08','10:00',2,'Тест',?)").run(userId,Date.now());
 const old=await req('/login',{username:'old_login',password:newPassword});
 assert.equal(old.json.user.id,userId);
 const h=old.json.token;
 assert.equal((await auth('bind','start',{email:'new@example.test',password:'incorrect-password'},h)).status,403);
 assert.equal((await auth('bind','start',{email:'new@example.test',password:newPassword})).status,401);
 const bind=await auth('bind','start',{email:'new@example.test',password:newPassword},h);
 assert.equal(bind.status,200);
 const newCode=await mail.code(2);
 assert.equal((await auth('bind','finish',{challengeId:bind.json.challengeId,code:newCode},h)).status,200);
 assert.equal((await req('/login',{email:'new@example.test',password:newPassword})).json.user.id,userId);
 assert.equal((await req('/login',{username:'old_login',password:newPassword})).json.user.id,userId);
 assert.equal(db.prepare("SELECT driver_id FROM rides WHERE id='preserved-ride'").get().driver_id,userId);
 assert.equal(db.prepare('SELECT 1 FROM email_challenges WHERE id=?').get(bind.json.challengeId),undefined);
 assert.equal(normalizeEmail('a\r\n@example.test'),null);
 console.log('PASS: TLS email capture, signup, web cookie and Android API token, reset, legacy binding and stable user ID');
}finally{db.close();await app.stop();await mail.close()}

// Fake clock verifies elapsed time and retry limits without sleeps or real mail.
const mem=new DatabaseSync(':memory:');let now=1_000_000;const codes=[];
try{
 mem.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT UNIQUE,salt TEXT, hash TEXT,name TEXT,phone TEXT,role TEXT,created INTEGER,blocked_at INTEGER);
 CREATE TABLE privacy_consents(a,b,c,d,e);CREATE TABLE sessions(token_hash,user_id);CREATE TABLE session_mfa(token_hash);`);
 migrateEmail(mem);
 const service=createEmailAuth(mem,{mailer:{secret:'isolated-check',async send(e,c){codes.push(c)}},hash:async(p,s)=>p+s,validPassword:p=>typeof p==='string'&&p.length>=8,jsonError:(message,status=400)=>Object.assign(Error(message),{status}),isUnavailable:()=>false,policyVersion:()=>1,clock:()=>now});
 const call=(action,data)=>service.request('register',action,data,null);
 const one=await call('start',signup('attempts@example.test'));
 const different=codes[0]==='000000'?'111111':'000000';
 for(let i=0;i<5;i++)await assert.rejects(call('finish',{...one,code:different}));
 await assert.rejects(call('finish',{...one,code:codes[0]}));
 const two=await call('start',signup('expired@example.test'));
 now+=600_001;
 await assert.rejects(call('finish',{...two,code:codes[1]}));
 const three=await call('start',signup('resend@example.test'));
 await assert.rejects(call('resend',three),{status:429});
 now+=60_000;
 await call('resend',three);
 assert.equal((await call('finish',{...three,code:codes[3]})).ok,true);
 console.log('PASS: five-attempt ceiling, expiration and resend cooldown');
}finally{mem.close()}
