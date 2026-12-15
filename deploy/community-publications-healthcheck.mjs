import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
const db=new DatabaseSync(join(process.env.DATA_DIR||'/var/lib/po-puti','po-puti.sqlite'),{readOnly:true});
try{
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='community_publications_schema'").get())console.log('COMMUNITY_PUBLICATIONS_NOT_INSTALLED');
 else{
  const enabled=db.prepare('SELECT count(*) n FROM community_publication_settings WHERE enabled=1').get().n;
  const worker=db.prepare("SELECT * FROM background_state WHERE name='community_publications'").get();
  const errors=db.prepare("SELECT count(*) n FROM community_publications p JOIN community_publication_settings s ON s.platform=p.platform AND s.target=p.target WHERE s.enabled=1 AND p.status IN ('failed','uncertain')").get().n;
  const backlog=db.prepare("SELECT count(*) n FROM community_publications p JOIN community_publication_settings s ON s.platform=p.platform AND s.target=p.target WHERE s.enabled=1 AND p.status IN ('pending','retry') AND p.updated<? AND p.next_attempt<=?").get(Date.now()-3600000,Date.now()).n;
  if(enabled&&(!worker?.last_finished_at||worker.last_finished_at<Date.now()-300000||worker.last_error||errors||backlog>100))throw Error();
  const vkEnabled=db.prepare("SELECT enabled FROM community_publication_settings WHERE platform='vk'").get()?.enabled;
  if(vkEnabled&&process.env.VK_OAUTH_CLIENT_ID){const auth=db.prepare("SELECT * FROM background_state WHERE name='vk_publication_oauth'").get();if(!auth?.last_finished_at||auth.last_finished_at<Date.now()-300000||auth.last_error)throw Error();}
  console.log('COMMUNITY_PUBLICATIONS_HEALTH_OK: enabled='+enabled+', delivery_errors='+errors+', delayed='+backlog);
 }
}catch{console.error('COMMUNITY_PUBLICATIONS_HEALTH_FAILED: inspect publication targets, permissions and queue in the admin panel');process.exitCode=1;}finally{db.close()}
