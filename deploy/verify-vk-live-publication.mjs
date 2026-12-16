// Force one same-post refresh through the actual shared worker. Only outbox
// metadata changes; no fake rides, bookings, cancellations or separate posters.
import {readFile,lstat,mkdir,chmod} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {DatabaseSync,backup} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const fail=code=>Object.assign(Error('Live verification failed; credentials redacted'),{code});
async function main(){
 process.umask(0o077);if(process.getuid?.()!==0)throw fail('root_required');
 const env=parseEnv(await readFile('/etc/po-puti/po-puti.env','utf8')),group=env.VK_PUBLICATION_GROUP_ID||env.VK_GROUP_ID,ride=env.VK_OAUTH_VERIFY_RIDE_ID;
 if(!/^\d{1,15}$/.test(group||'')||!/^[-a-f0-9]{36}$/.test(ride||'')||!env.DATA_DIR?.startsWith('/'))throw fail('selected_real_ride_configuration_required');
 const state=await(await fetch('http://127.0.0.1:'+(env.PORT||8080)+'/api/bots/vk/oauth/status',{signal:AbortSignal.timeout(5000)})).json();
 if(!state.connected||!state.publishingEnabled)throw fail('owner_vk_authorization_required');
 const file=join(env.DATA_DIR,'vk-publication-oauth','credentials.env'),s=await lstat(file);
 if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)||s.size>50000)throw fail('private_credentials_required');
 const value=JSON.parse(Buffer.from(parseEnv(await readFile(file,'utf8')).VK_PUBLICATION_CREDENTIALS_BASE64||'','base64').toString());
 if(value.clientId!==env.VK_OAUTH_CLIENT_ID||value.groupId!==group||typeof value.accessToken!=='string')throw fail('credential_target_mismatch');
 const db=new DatabaseSync(join(env.DATA_DIR,'po-puti.sqlite'));db.exec('PRAGMA busy_timeout=5000');
 try{
  const row=()=>db.prepare("SELECT p.*,r.revision FROM community_publications p JOIN community_ride_revisions r ON r.ride_id=p.ride_id WHERE p.platform='vk' AND p.target=? AND p.ride_id=?").get('-'+group,ride),before=row();
  if(!before||before.status!=='published'||!/^\d+$/.test(before.post_id||'')||before.published_revision!==before.revision)throw fail('verified_post_required');
  const folder=join('/var/backups/po-puti','vk-publication-verify-'+randomUUID());await mkdir(folder,{mode:0o700});
  const saved=join(folder,'before-verify.sqlite');await backup(db,saved);await chmod(saved,0o600);const copy=new DatabaseSync(saved,{readOnly:true});try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw fail('backup_integrity_failed')}finally{copy.close()}
  const started=Date.now();
  // Keeping post_id and clearing only the cache makes the real worker call
  // wall.edit + readback with its normal latest-data and revision-race checks.
  const changed=db.prepare("UPDATE community_publications SET payload_hash='',status='pending',next_attempt=0,updated=? WHERE id=? AND status='published' AND post_id=? AND published_revision=? AND updated=? AND payload_hash=?").run(started,before.id,before.post_id,before.published_revision,before.updated,before.payload_hash);
  if(changed.changes!==1)throw fail('publication_changed_retry');
  let after;for(let n=0;n<120;n++){after=row();if(after?.status==='published'&&after.verified_at>=started&&after.published_revision===after.revision)break;if(['failed','uncertain','withdrawn','skipped'].includes(after?.status))throw fail('worker_refresh_failed');await new Promise(r=>setTimeout(r,500));}
  if(after?.status!=='published'||after.post_id!==before.post_id||after.verified_at<started||after.published_revision!==after.revision)throw fail('worker_refresh_not_verified');
  async function vk(method,body){const r=await fetch('https://api.vk.com/method/'+method,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({v:'5.199',access_token:value.accessToken,...body}),redirect:'error',signal:AbortSignal.timeout(10000)}),d=await r.json();if(!r.ok||d.error)throw fail('wall_readback_rejected');return d.response;}
  const response=await vk('wall.getById',{posts:after.target+'_'+after.post_id}),items=Array.isArray(response)?response:response?.items||[],post=items.find(p=>String(p.id)===after.post_id&&String(p.owner_id)===after.target&&!p.is_deleted);
  const recent=await vk('wall.get',{owner_id:after.target,filter:'owner',count:100}),duplicates=(recent?.items||[]).filter(p=>!p.is_deleted&&String(p.from_id)===after.target&&String(p.text||'').includes('#/ride/'+ride));
  if(!post||!String(post.text||'').includes('#/ride/'+ride)||duplicates.length!==1)throw fail('post_or_dedup_readback_failed');
  console.log('VK_LIVE_EDIT_VERIFIED',JSON.stringify({verified:true,samePost:true,duplicateCount:duplicates.length,rideReferenceMatches:true,bookingLinkPresent:String(post.text).includes('Забронировать место:'),publishedRevisionMatches:true,publicUrl:'https://vk.com/wall'+after.target+'_'+after.post_id,backup:folder}));
 }finally{db.close()}
}
main().catch(e=>{console.error('VK_LIVE_EDIT_FAILED: '+(/^[a-z][a-z0-9_]{0,80}$/.test(e?.code||'')?e.code:'verification_failed'));process.exitCode=1});
