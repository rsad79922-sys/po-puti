import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
import {mailSink} from './helpers/smtp.mjs';
import {roadFixture} from './helpers/road.mjs';
const mail=await mailSink(),road=await roadFixture(5400);
const tokens={telegram:'isolated-telegram-token',max:'isolated-max-token'};
const app=await isolatedServer({...mail.env,...road.env,APP_ORIGINS:'https://localhost',TELEGRAM_BOT_TOKEN:tokens.telegram,MAX_BOT_TOKEN:tokens.max});
const password='isolated-email-password';let mailIndex=0,db;
async function req(path,data,client,headers={}){
 const r=await fetch(app.base+'/api'+path,{method:data===undefined?'GET':'POST',headers:{'content-type':'application/json',...(client?.token?{authorization:'Bearer '+client.token,origin:'https://localhost'}:{}),...(client?.cookie?{cookie:client.cookie,'x-po-puti-session':'cookie'}:{}),...headers},body:data===undefined?undefined:JSON.stringify(data)});
 return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
async function ok(...args){const r=await req(...args);assert.equal(r.status,200,args[0]+': '+JSON.stringify(r.data));return r}
async function register(email,headers={}){
 const {data:{challengeId}}=await ok('/email-auth/register/start',{email,name:'Участник',phone:'+79000000001',password,confirmPassword:password,termsAccepted:true});
 assert.equal((await req('/login',{email,password})).status,401,'Unconfirmed email must not sign in');
 await ok('/email-auth/register/finish',{challengeId,code:await mail.code(mailIndex++)});
 return (await ok('/login',{email,password},null,headers)).data;
}
function mini(provider,action='check'){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:randomUUID(),user:JSON.stringify({id:provider==='max'?202:101,first_name:'Единый профиль'})});
 const key=createHmac('sha256','WebAppData').update(tokens[provider]).digest();
 p.set('hash',createHmac('sha256',key).update([...p].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
 return {provider,initData:p.toString(),action};
}
try{
 const driver=await register('driver@example.test');
 assert.equal((await req('/register',{username:'email-policy-bypass',password})).status,409);
 const invite=(await ok('/bots/invite',{},driver)).data;
 const click=await fetch(app.base+'/r/'+invite.code+'/app',{redirect:'manual'});assert.equal(click.status,302);
 const referral=click.headers.get('set-cookie').split(';')[0];
 const passenger=await register('passenger@example.test',{cookie:referral});
 const web=await ok('/login',{email:'passenger@example.test',password},null,{'x-po-puti-session':'cookie'});
 assert(web.cookie);assert.equal(web.data.token,undefined);const pwa={cookie:web.cookie};
 for(const provider of ['telegram','max']){
  const launch=mini(provider,'link');
  const linked=(await ok('/mini-auth',{...launch,login:'passenger@example.test',password})).data;
  assert.equal(linked.user.id,passenger.user.id,'Messenger must link to the existing verified account');
  assert.equal((await req('/mini-auth',launch)).status,401,'Launch data cannot be replayed');
  assert.equal((await ok('/mini-auth',mini(provider))).data.user.id,passenger.user.id);
 }
 const date=new Date(Date.now()+4*86400000).toISOString().slice(0,10),points=[];
 for(const city of ['Москва','Тверь'])points.push((await ok('/places?q='+encodeURIComponent(city),undefined,driver)).data.items[0]);
 const input={from:'Москва',to:'Тверь',date,time:'12:00',seats:2,price:500,car:'Тестовый автомобиль',routePoints:points};
 const quote=(await ok('/routes/estimate',input,driver)).data;
 const ride=(await ok('/rides',{...input,routeQuoteId:quote.routeQuoteId,clientKey:'unified_'+randomUUID()},driver)).data;
 const found=(await ok('/search?type=private&from='+encodeURIComponent('Москва')+'&to='+encodeURIComponent('Тверь')+'&date='+date,undefined,pwa)).data;
 assert(found.private.items.some(r=>r.id===ride.id));
 const booking=(await ok('/requests',{rideId:ride.id},pwa)).data;
 assert.equal((await req('/requests/'+booking.id+'/accept',{},passenger)).status,403);
 await ok('/requests/'+booking.id+'/accept',{},driver);
 for(const session of [passenger,pwa])assert.equal((await ok('/state',undefined,session)).data.requests.find(r=>r.id===booking.id).status,'accepted');
 const reset=(await ok('/email-auth/reset/start',{email:'passenger@example.test'})).data;
 const next='isolated-reset-password';await ok('/email-auth/reset/finish',{challengeId:reset.challengeId,code:await mail.code(mailIndex++),password:next,confirmPassword:next});
 assert.equal((await req('/state',undefined,passenger)).status,401);assert.equal((await req('/state',undefined,pwa)).status,401);
 const restored=(await ok('/login',{email:'passenger@example.test',password:next})).data;
 assert.equal(restored.user.id,passenger.user.id);
 assert.equal((await ok('/state',undefined,restored)).data.requests.find(r=>r.id===booking.id).status,'accepted');
 for(const provider of ['telegram','max'])assert.equal((await ok('/mini-auth',mini(provider))).data.user.id,passenger.user.id);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 assert.equal(db.prepare('SELECT code FROM bot_attributions WHERE user_id=?').get(passenger.user.id).code,invite.code);
 assert.equal(db.prepare('SELECT count(*) n FROM users WHERE id IN (?,?)').get(driver.user.id,passenger.user.id).n,2);
 console.log('PASS: confirmed email + Telegram + MAX share one identity, referral attribution, PWA cookie/Android Bearer search and booking, authorization, reset revocation and preserved trips');
}finally{db?.close();await app.stop();await mail.close();await road.stop()}
