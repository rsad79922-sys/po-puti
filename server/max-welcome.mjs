// Isolated welcome flow; no user registration, account or trip mutation.
import {createHmac,timingSafeEqual,X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {request} from 'node:https';
export const MAX_BOT_USERNAME='se1000013621_bot';
export const MAX_WELCOME_URL='https://vputipoputka.ru/api/bots/webhook/max-welcome';
export const MAX_WELCOME_TYPES=['bot_started','message_created'];
export const MAX_PROFILE_DESCRIPTION='🚗 «По пути» — попутчики и свободные места в машине. 📍 Найдите поездку или создайте свою. 💰 Экономьте на дороге. 🤝 Путешествуйте вместе! 👇 Откройте приложение.';
export const MAX_WELCOME_TEXT='👋 **Приветствуем в «По пути»!**\n\n🚗 Ищете попутчика или свободное место в автомобиле?\n\n📍 Найдите подходящую поездку или создайте свою.\n💰 Экономьте на дороге.\n🤝 Путешествуйте вместе.\n\nНеважно, куда вы едете, главное, чтобы нам было по пути!\n\n👇 Открывайте приложение и отправляйтесь в дорогу!';
export function welcomeSecret(token){return createHmac('sha256',token).update('po-puti:max-welcome:v1:webhook-secret').digest('hex')}
const fail=(message,status)=>Object.assign(new Error(message),{status});
function maxCa(){
 const ca=readFileSync(new URL('./max-api-root-ca.pem',import.meta.url)),root=new X509Certificate(ca);
 if(!root.ca||root.fingerprint256!=='D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31')throw Error('MAX root certificate mismatch');
 return ca;
}
// Trust this CA only for the official MAX API; no global trust changes or redirects.
export function maxApi(token,path,{method='GET',body}={}){
 if(!/^\/(?:me(?:\/commands)?|subscriptions|messages(?:\?user_id=\d+)?)$/.test(path))throw Error('Unexpected MAX API path');
 return new Promise((resolve,reject)=>{
  const data=body===undefined?undefined:JSON.stringify(body);
  const req=request('https://platform-api2.max.ru'+path,{ca:maxCa(),method,timeout:4500,headers:{Authorization:token,...(data?{'content-type':'application/json','content-length':Buffer.byteLength(data)}:{})}},res=>{
   let text='';res.setEncoding('utf8');res.on('data',c=>{text+=c;if(text.length>262144)req.destroy(Error('response limit'))});
   res.on('error',reject);res.on('end',()=>{try{if(res.statusCode!==200)throw Error('MAX HTTP '+res.statusCode);const value=JSON.parse(text);if(!value||value.success===false)throw Error('MAX declined request');resolve(value)}catch(e){reject(e)}});
  });
  req.on('timeout',()=>req.destroy(Error('MAX timeout')));req.on('error',reject);req.end(data);
 });
}
export function welcomeMessage(){return {text:MAX_WELCOME_TEXT,format:'markdown',notify:false,attachments:[{type:'inline_keyboard',payload:{buttons:[[{type:'open_app',text:'Открыть «По пути»',web_app:MAX_BOT_USERNAME}]]}}]}}
function recipient(update,now){
 if(!Number.isSafeInteger(update?.timestamp)||update.timestamp>now+60000||update.timestamp<now-60*60*1000)return null;
 if(update.update_type==='bot_started'){
  const id=update.user?.user_id;if(!Number.isSafeInteger(id)||id<=0||update.user?.is_bot===true)return null;
  return {id,event:'start:'+update.timestamp,automatic:true};
 }
 if(update.update_type!=='message_created')return null;
 const m=update.message;
 if(m?.recipient?.chat_type!=='dialog'||m?.sender?.is_bot===true||!Number.isSafeInteger(m?.sender?.user_id)||m.sender.user_id<=0)return null;
 const t=m.body?.text;
 if(typeof t!=='string'||!/^\/(?:start|help)(?:\s|$)/i.test(t.trim())||typeof m.body?.mid!=='string'||m.body.mid.length>256)return null;
 return {id:m.sender.user_id,event:'command:'+m.body.mid,automatic:false};
}
export function createMaxWelcome({token=process.env.MAX_BOT_TOKEN,sendMessage=(id,body)=>maxApi(token,'/messages?user_id='+id,{method:'POST',body}),clock=Date.now}={}){
 // Bounded transient deduplication: hash only, no user information persisted.
 const seen=new Map(),recent=new Map(),pending=new Set();
 const hash=s=>createHmac('sha256',token).update(s).digest('hex');
 const clean=(map,now)=>{for(const [k,v] of map)if(v<=now)map.delete(k);while(map.size>=10000)map.delete(map.keys().next().value)};
 return async function receive(data,headers){
  if(!token)throw fail('MAX не подключён',503);
  const actual=headers['x-max-bot-api-secret'],expected=welcomeSecret(token);
  if(typeof actual!=='string'||!/^\w{64}$/.test(actual)||actual.length!==expected.length||!timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))throw fail('Запрос не авторизован',403);
  const now=clock(),target=recipient(data,now);
  if(!target)return {ok:true,ignored:true};
  clean(seen,now);clean(recent,now);
  const user=hash('user:'+target.id),event=hash(target.id+':'+target.event);
  if(seen.has(event)||pending.has(user)||(target.automatic&&recent.has(user)))return {ok:true,duplicate:true};
  if(pending.size>=100)throw fail('MAX временно перегружен',503);
  pending.add(user);
  try{
   const sent=await sendMessage(target.id,welcomeMessage());
   if(!sent?.message?.body?.mid)throw Error('MAX message receipt missing');
   seen.set(event,now+60*60*1000);recent.set(user,now+10*60*1000);
   return {ok:true};
  }catch{throw fail('MAX не подтвердил отправку',503)}
  finally{pending.delete(user)}
 };
}
