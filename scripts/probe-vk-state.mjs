// Read-only live readiness check. Print only allowlisted health and callback flags.
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {spawnSync} from 'node:child_process';

const config=parseEnv(readFileSync(process.argv[2],'utf8'));
async function vk(method,extra={}){
 const response=await fetch('https://api.vk.com/method/'+method,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({v:'5.199',access_token:config.VK_BOT_TOKEN,group_id:config.VK_GROUP_ID,...extra}),redirect:'error',signal:AbortSignal.timeout(10000)});
 const data=await response.json();if(!response.ok||data.error)throw Error('provider');return data.response;
}
try{
 const communityResponse=await vk('groups.getById');
 const community=(Array.isArray(communityResponse)?communityResponse:communityResponse?.groups)?.find(g=>String(g.id)===config.VK_GROUP_ID);
 if(community)console.log('VK_PUBLIC_COMMUNITY',JSON.stringify({id:Number(community.id),name:String(community.name||'').slice(0,200),screenName:/^[A-Za-z0-9_.]{1,100}$/.test(community.screen_name||'')?community.screen_name:null}));
 const response=await fetch('http://127.0.0.1:'+(config.PORT||8080)+'/api/health',{redirect:'error',signal:AbortSignal.timeout(5000)}),data=await response.json();
 console.log('VK_APPLICATION_HEALTH',JSON.stringify({ok:response.ok&&data.ok===true}));
 const servers=await vk('groups.getCallbackServers'),server=servers?.items?.find(s=>s.url===config.PUBLIC_ORIGIN+'/api/bots/webhook/vk');
 const status=['unconfigured','failed','wait','ok'].includes(server?.status)?server.status:'missing';
 console.log('VK_CALLBACK_HEALTH',JSON.stringify({status}));
 if(server){const settings=await vk('groups.getCallbackSettings',{server_id:String(server.id)});console.log('VK_CALLBACK_EVENTS',JSON.stringify({messageNewEnabled:!!settings?.events?.message_new}));}
 const check=spawnSync(process.execPath,['/opt/po-puti/deploy/bots-healthcheck.mjs'],{encoding:'utf8',timeout:10000,env:{...process.env,DATA_DIR:config.DATA_DIR||'/var/lib/po-puti'}});
 console.log('VK_WORKER_HEALTH',JSON.stringify({ok:check.status===0&&/^BOTS_HEALTH_OK:/.test(check.stdout||'')}));
 if(status!=='ok'||check.status!==0)process.exitCode=1;
}catch{console.log('VK_LIVE_CHECK_FAILED: provider or local health unavailable; no private data exported');process.exitCode=1;}
