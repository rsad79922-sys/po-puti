import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync((process.env.DATA_DIR||'/var/lib/po-puti')+'/po-puti.sqlite',{readOnly:true});
try{
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='bots_schema'").get()){console.log('BOTS_NOT_INSTALLED');}
 else {
  const enabled=db.prepare('SELECT count(*) n FROM bot_settings WHERE enabled=1').get().n;
  const worker=db.prepare("SELECT * FROM background_state WHERE name='bots'").get();
  const failures=db.prepare("SELECT count(*) n FROM bot_outbox WHERE status IN ('failed','uncertain') AND created>?").get(Date.now()-86400000).n;
  const backlog=db.prepare("SELECT count(*) n FROM bot_outbox WHERE status IN ('pending','retry') AND created<?").get(Date.now()-3600000).n;
  if(enabled&&(!worker?.last_finished_at||worker.last_finished_at<Date.now()-300000||worker.last_error)||enabled&&(failures>0||backlog>100))throw Error('Bot worker heartbeat, errors or delivery backlog require attention in the admin panel');
  console.log('BOTS_HEALTH_OK: enabled='+enabled+', delivery_errors_24h='+failures+', backlog_1h='+backlog);
 }
}catch(error){console.error('BOTS_HEALTH_FAILED: '+error.message);process.exitCode=1;}finally{db.close();}
