// Read-only live VK ID and actual community-post inspection. Never export the
// credential bundle, state/verifier files, VK user IDs or post text.
import {readFileSync,lstatSync,existsSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
const env=parseEnv(readFileSync(process.argv[2],'utf8')),dataDir=env.DATA_DIR||'/var/lib/po-puti',base='http://127.0.0.1:'+(env.PORT||8080);
const db=new DatabaseSync(join(dataDir,'po-puti.sqlite'),{readOnly:true});
try{
 const health=await(await fetch(base+'/api/health',{signal:AbortSignal.timeout(5000)})).json();console.log('VK_SERVER_APPLICATION_HEALTH',JSON.stringify({ok:health.ok===true,release:/^[a-f0-9]{40}$/.test(health.release||'')?health.release:null}));
 const r=await fetch(base+'/api/bots/vk/oauth/status',{signal:AbortSignal.timeout(5000)}),status=await r.json();
 console.log('VK_SERVER_OAUTH_STATUS',JSON.stringify({configured:r.ok&&status.configured===true,connected:r.ok&&status.connected===true,expiresAt:Number.isSafeInteger(status.expiresAt)?status.expiresAt:null,publishingEnabled:status.publishingEnabled===true,lastError:/^[a-z][a-z0-9_]{0,80}$/.test(status.lastError||'')?status.lastError:null}));
 if(env.VK_OAUTH_VERIFY_RIDE_ID){const ride=db.prepare('SELECT * FROM rides WHERE id=?').get(env.VK_OAUTH_VERIFY_RIDE_ID),{lifecycle}=await import('/opt/po-puti/server/lifecycle.mjs');console.log('VK_SERVER_REAL_RIDE',JSON.stringify({present:!!ride,phase:ride?lifecycle(db).describe(ride).phase:null,moderationBlocked:!!ride?.moderation_blocked}));}
 console.log('VK_SERVER_BACKGROUND',JSON.stringify(db.prepare("SELECT name,last_finished_at,last_error FROM background_state WHERE name IN ('bots','community_publications','vk_publication_oauth')").all().map(x=>({name:x.name,recent:!!x.last_finished_at&&Date.now()-x.last_finished_at<300000,error:x.last_error?(/^[a-z][a-z0-9_]{0,80}$/.test(x.last_error)?x.last_error:'present_redacted'):null}))));
 const file=join(dataDir,'vk-publication-oauth','credentials.env');let token='';
 if(existsSync(file)){const s=lstatSync(file);const safe=s.isFile()&&!s.isSymbolicLink()&&(s.mode&0o077)===0&&s.size<50000;console.log('VK_SERVER_SECRET_STORAGE',JSON.stringify({privateRegularFile:safe}));if(safe&&status.connected){const bundle=JSON.parse(Buffer.from(parseEnv(readFileSync(file,'utf8')).VK_PUBLICATION_CREDENTIALS_BASE64||'','base64').toString());if(typeof bundle.accessToken==='string'&&bundle.expiresAt>Date.now())token=bundle.accessToken;}}
 const job=db.prepare("SELECT p.*,r.revision FROM community_publications p JOIN community_ride_revisions r ON r.ride_id=p.ride_id WHERE p.platform='vk' AND p.target=? AND (?='' OR p.ride_id=?) ORDER BY p.updated DESC LIMIT 1").get('-'+(env.VK_PUBLICATION_GROUP_ID||env.VK_GROUP_ID),env.VK_OAUTH_VERIFY_RIDE_ID||'',env.VK_OAUTH_VERIFY_RIDE_ID||'');
 if(job){console.log('VK_SERVER_PUBLICATION',JSON.stringify({status:job.status,verifiedAt:job.verified_at||null,publicUrl:job.remote_url||null,publishedRevisionMatches:job.published_revision===job.revision}));
  if(token&&job.post_id){const response=await fetch('https://api.vk.com/method/wall.getById',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({v:'5.199',access_token:token,posts:job.target+'_'+job.post_id}),redirect:'error',signal:AbortSignal.timeout(10000)}),d=await response.json(),posts=Array.isArray(d.response)?d.response:d.response?.items||[],post=posts.find(p=>String(p.id)===job.post_id&&String(p.owner_id)===job.target);console.log('VK_SERVER_WALL_READBACK',JSON.stringify({ok:!!post&&!post.is_deleted,apiCode:Number.isInteger(d.error?.error_code)?d.error.error_code:null,rideReferenceMatches:!!post&&String(post.text||'').includes('#/ride/'+job.ride_id)}));}
 }else console.log('VK_SERVER_PUBLICATION',JSON.stringify({present:false}));
}catch{console.log('VK_SERVER_INSPECTION_FAILED: provider or local state unavailable; credentials and content redacted');process.exitCode=1;}finally{db.close()}
