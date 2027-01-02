// Explicit one-time activation AFTER the release is available on the live site.
// Reads existing bot settings; refuses to replace other subscriptions or commands.
import {maxApi,MAX_BOT_USERNAME,MAX_WELCOME_URL,MAX_WELCOME_TYPES,welcomeSecret} from '../server/max-welcome.mjs';
const token=process.env.MAX_BOT_TOKEN;
const commandChoices=[{name:'start',description:'Открыть «По пути»'},{name:'help',description:'Как пользоваться приложением'}];
let stage='preflight';
try{
 if(!token)throw Error('missing token');
 const me=await maxApi(token,'/me');
 if(!me.is_bot||String(me.username).toLowerCase()!==MAX_BOT_USERNAME)throw Error('incorrect bot');
 const secret=welcomeSecret(token);
 const body=JSON.stringify({update_type:'healthcheck',timestamp:Date.now()});
 const probe=x=>fetch(MAX_WELCOME_URL,{method:'POST',headers:{'content-type':'application/json','x-max-bot-api-secret':x},body,redirect:'error',signal:AbortSignal.timeout(10000)});
 const invalid=await probe('invalid-probe-secret');if(invalid.status!==403)throw Error('unauthenticated route not rejected');
 const valid=await probe(secret);if(valid.status!==200||!(await valid.json()).ignored)throw Error('authenticated non-sending route not ready');
 console.log('MAX_WELCOME_ROUTE_VERIFIED');
 const list=async()=>{const r=await maxApi(token,'/subscriptions');if(!Array.isArray(r.subscriptions))throw Error('invalid subscription data');return r.subscriptions};
 const equalTypes=x=>Array.isArray(x)&&[...x].sort().join(',')===[...MAX_WELCOME_TYPES].sort().join(',');
 const matches=s=>s.url===MAX_WELCOME_URL&&equalTypes(s.update_types);
 const previous=await list();
 if(previous.some(x=>!matches(x)))throw Error('existing subscription, do not overwrite');
 stage='subscription';
 if(!previous.length){
  const r=await maxApi(token,'/subscriptions',{method:'POST',body:{url:MAX_WELCOME_URL,update_types:MAX_WELCOME_TYPES,secret}});
  if(r.success!==true)throw Error('subscription not confirmed');
 }
 if(!(await list()).some(matches))throw Error('subscription readback missing');
 console.log('MAX_WELCOME_SUBSCRIPTION_VERIFIED');
 stage='commands';
 const commands=Array.isArray(me.commands)?me.commands:[];
 if(commands.some(x=>typeof x.name!=='string'||typeof x.description!=='string'))throw Error('unexpected command data');
 const desired=commands.map(({name,description})=>({name,description}));
 for(const c of commandChoices)if(!desired.some(x=>x.name===c.name))desired.push(c);
 if(desired.length!==commands.length){
  const r=await maxApi(token,'/me/commands',{method:'PATCH',body:{commands:desired}});
  if(r.success!==true)throw Error('commands not confirmed');
 }
 const final=await maxApi(token,'/me');
 if(!commandChoices.every(c=>final.commands?.some(x=>x.name===c.name)))throw Error('commands readback missing');
 console.log('MAX_WELCOME_COMMANDS_VERIFIED');
}catch(e){
 // No secrets, user information, response bodies, or headers in logs.
 console.error('MAX_WELCOME_ACTIVATION_FAILED '+stage+' '+(/^(?:MAX HTTP \d{3}|MAX declined request|MAX timeout|missing token|incorrect bot|unauthenticated route not rejected|authenticated non-sending route not ready|invalid subscription data|existing subscription, do not overwrite|subscription not confirmed|subscription readback missing|unexpected command data|commands not confirmed|commands readback missing)$/.test(e.message)?e.message:'request failed'));
 process.exitCode=1;
}
