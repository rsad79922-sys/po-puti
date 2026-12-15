// Read-only live diagnosis; never export trip details, credentials, personal IDs or raw logs.
import {readFileSync,existsSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const config=parseEnv(readFileSync(process.argv[2],'utf8'));
const db=new DatabaseSync(join(config.DATA_DIR||'/var/lib/po-puti','po-puti.sqlite'),{readOnly:true}),since=Date.now()-7*86400000;
try{
 const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 const recent=db.prepare('SELECT count(*) n FROM rides WHERE created>=?').get(since).n;
 const candidates=db.prepare("SELECT r.id FROM rides r JOIN users u ON u.id=r.driver_id WHERE r.created>=? AND r.cancelled=0 AND r.moderation_blocked=0 AND u.blocked_at IS NULL AND NOT EXISTS(SELECT 1 FROM account_deletions d WHERE d.user_id=r.driver_id) AND r.departure_at>? AND r.seats-(SELECT COALESCE(SUM(seats),0) FROM requests WHERE ride_id=r.id AND status='accepted')>0 ORDER BY r.created DESC LIMIT 2").all(since,Date.now());
 console.log('COMMUNITY_REAL_RIDE_CANDIDATE',JSON.stringify({unique:candidates.length===1,multiple:candidates.length>1,publicUrl:candidates.length===1&&/^https:\/\/[^/]+$/.test(config.PUBLIC_ORIGIN||'')?config.PUBLIC_ORIGIN+'/#/ride/'+encodeURIComponent(candidates[0].id):null}));
 const events=table('bot_ride_events')?db.prepare('SELECT done,count(*) n FROM bot_ride_events WHERE created>=? GROUP BY done').all(since):[];
 const subscribers=table('bot_route_subscriptions')?db.prepare('SELECT count(*) n FROM bot_route_subscriptions WHERE active=1 AND expires>?').get(Date.now()).n:0;
 console.log('COMMUNITY_PUBLICATION_PIPELINE',JSON.stringify({recentRidesExist:recent>0,rideEventsExist:events.some(e=>e.n>0),rideEventsProcessed:events.some(e=>e.done===1&&e.n>0),activeRouteSubscribersExist:subscribers>0,publicPublisherInstalled:existsSync('/opt/po-puti/server/community-publications.mjs'),publicQueueInstalled:table('community_publications')}));
 console.log('COMMUNITY_PUBLICATION_CONFIG',JSON.stringify({telegramTokenPresent:!!config.TELEGRAM_BOT_TOKEN,telegramTargetPresent:!!config.TELEGRAM_PUBLICATION_CHAT_ID,vkCommunityConfigured:!!config.VK_GROUP_ID,vkWallTokenPresent:!!config.VK_WALL_TOKEN}));
 try{
  const response=await fetch('http://127.0.0.1:'+(config.PORT||8080)+'/api/health',{redirect:'error',signal:AbortSignal.timeout(5000)}),health=await response.json();
  console.log('COMMUNITY_APPLICATION_HEALTH',JSON.stringify({ok:response.ok&&health.ok===true,release:/^[a-f0-9]{40}$/.test(health.release||'')?health.release:null}));
 }catch{console.log('COMMUNITY_APPLICATION_HEALTH',JSON.stringify({ok:false}))}
 if(table('community_publications_schema')){
  const schema=db.prepare('SELECT max(version) version FROM community_publications_schema').get();
  const triggers=db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name IN ('community_new_ride','community_ride_changed','community_ride_deleted','community_booking_inserted','community_booking_changed','community_booking_deleted','community_driver_changed','community_account_erased')").get();
  const monitor=spawnSync(process.execPath,['/opt/po-puti/deploy/community-publications-healthcheck.mjs'],{encoding:'utf8',timeout:10000,env:{...process.env,DATA_DIR:config.DATA_DIR||'/var/lib/po-puti'}});
  console.log('COMMUNITY_PUBLICATION_RUNTIME',JSON.stringify({schemaVersion:schema.version,installedTriggers:triggers.n,monitorOk:monitor.status===0&&/^COMMUNITY_PUBLICATIONS_HEALTH_OK:/.test(monitor.stdout||'')}));
  console.log('COMMUNITY_PUBLICATION_CHANNELS',JSON.stringify(db.prepare('SELECT platform,enabled FROM community_publication_settings ORDER BY platform').all()));
 }
 if(table('community_publications'))console.log('COMMUNITY_PUBLICATION_JOBS',JSON.stringify(db.prepare('SELECT platform,status,count(*) total FROM community_publications GROUP BY platform,status').all()));
 const journal=spawnSync('journalctl',['-u','po-puti','--since','24 hours ago','--no-pager','-o','cat'],{encoding:'utf8',timeout:10000,maxBuffer:2000000});
 console.log('COMMUNITY_SERVER_LOG_FLAGS',JSON.stringify({botWorkerErrorSeen:(journal.stdout||'').includes('[bots-worker] failed'),publicationWorkerErrorSeen:(journal.stdout||'').includes('[community-publications] failed')}));
 if(config.VK_BOT_TOKEN&&config.VK_GROUP_ID)for(const method of ['groups.getTokenPermissions','wall.get']){
  try{
   const response=await fetch('https://api.vk.com/method/'+method,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({v:'5.199',access_token:config.VK_BOT_TOKEN,...(method==='wall.get'?{owner_id:'-'+config.VK_GROUP_ID,count:'1',filter:'owner'}:{})}),redirect:'error',signal:AbortSignal.timeout(10000)});
   const data=await response.json();console.log('COMMUNITY_VK_ACCESS',JSON.stringify({method,http:response.status,ok:!data.error,apiCode:Number.isSafeInteger(data.error?.error_code)?data.error.error_code:null,scopes:method==='groups.getTokenPermissions'?(data.response?.permissions||[]).map(p=>p.name).filter(n=>['messages','manage','photos','docs','wall','groups'].includes(n)):undefined}));
  }catch{console.log('COMMUNITY_VK_ACCESS',JSON.stringify({method,status:'network_or_response_error'}))}
 }
 try{const response=await fetch('https://api.telegram.org/',{redirect:'manual',signal:AbortSignal.timeout(6000)});console.log('COMMUNITY_TELEGRAM_CONNECTIVITY',JSON.stringify({http:response.status}));await response.body?.cancel();}catch{console.log('COMMUNITY_TELEGRAM_CONNECTIVITY',JSON.stringify({status:'network_unavailable'}))}
}finally{db.close()}
