import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,chmod,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {prepareBotCredentials,writeBotEnv,registerBotProviders,enableBotChannels} from '../deploy/configure-bots.mjs';

const calls=[],telegramToken='123456:'+'x'.repeat(35),vkToken='vk1.'+'y'.repeat(40);
const fetcher=async(url,options)=>{
 const method=new URL(url).pathname.split('/').at(-1);
 const body=options.body instanceof URLSearchParams?Object.fromEntries(options.body):JSON.parse(options.body);calls.push({method,body});
 const response={getMe:{is_bot:true,username:'poputi_fixture_bot'},getWebhookInfo:{url:'https://app.example.test/api/bots/webhook/telegram'},'groups.getCallbackConfirmationCode':{code:'confirmation'},'groups.getCallbackServers':{items:[{id:7,title:'PoPuti',url:'https://app.example.test/api/bots/webhook/vk'}]},'groups.getCallbackSettings':{events:{message_new:1}}}[method]??true;
 return new Response(JSON.stringify(method.startsWith('groups.')?{response}:{ok:true,result:response}));
};
const values=await prepareBotCredentials({telegramToken,vkToken,vkGroupId:'1234'},{fetcher});
assert.equal(values.TELEGRAM_BOT_USERNAME,'poputi_fixture_bot');assert.equal(values.VK_CONFIRMATION_CODE,'confirmation');assert.match(values.TELEGRAM_WEBHOOK_SECRET,/^[a-f0-9]{64}$/);assert.match(values.VK_CALLBACK_SECRET,/^[a-f0-9]{48}$/,'VK secret_key must fit the documented maximum of 50 characters');
assert(!calls.some(c=>c.method==='setWebhook'),'credential validation does not change callbacks');
await assert.rejects(prepareBotCredentials({telegramToken:'unsafe\nvalue'},{fetcher}),/format/);
await assert.rejects(prepareBotCredentials({vkToken,vkGroupId:'-1'},{fetcher}),/Invalid/);
const dir=await mkdtemp(join(tmpdir(),'poputi-bots-setup-'));
try{
 const file=join(dir,'private.env'),backup=join(dir,'backups');
 const old='PUBLIC_ORIGIN=https://app.example.test\nSMTP_PASSWORD=keep-private-$value\nROUTING_PROVIDER=brouter\nTELEGRAM_BOT_TOKEN=prior-value\n';
 await writeFile(file,old,{mode:0o640});await chmod(file,0o640);
 const installed=await writeBotEnv(file,values,backup),updated=await readFile(file,'utf8');
 assert(updated.includes('SMTP_PASSWORD=keep-private-$value'));assert(updated.includes('ROUTING_PROVIDER=brouter'));assert.equal(updated.match(/TELEGRAM_BOT_TOKEN=/g).length,1);assert.equal(await readFile(installed.saved,'utf8'),old);
 assert.equal((await stat(installed.saved)).mode&0o777,0o600);assert.equal((await stat(file)).mode&0o777,0o640);
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE bot_settings(platform TEXT PRIMARY KEY,enabled INTEGER);INSERT INTO bot_settings VALUES('telegram',0),('vk',0);CREATE TABLE admin_audit_log(id TEXT PRIMARY KEY,actor_id TEXT,created_at INTEGER,entity_type TEXT,entity_id TEXT,action TEXT,old_value TEXT,new_value TEXT,reason TEXT)");enableBotChannels(db,['telegram','vk']);assert.equal(db.prepare('SELECT sum(enabled) n FROM bot_settings').get().n,2);assert.equal(db.prepare('SELECT count(*) n FROM admin_audit_log').get().n,2);db.close();
 const providers=await registerBotProviders(installed.env,{fetcher});assert.deepEqual(providers,['telegram','vk']);
 assert(calls.some(c=>c.method==='groups.editCallbackServer'&&c.body.server_id==='7'));
 assert(!calls.some(c=>c.method==='groups.addCallbackServer'),'reconfiguration updates existing callback instead of creating duplicates');
 assert(calls.some(c=>c.method==='setWebhook'&&c.body.drop_pending_updates===false));
 assert(calls.some(c=>c.method==='groups.setCallbackSettings'&&c.body.message_new==='1'));
 await chmod(file,0o644);await assert.rejects(writeBotEnv(file,values,backup),/private/);
 console.log('PASS: provider identity/permissions validation, protected env backup/atomic update, unrelated settings preserved, callback registration and idempotent VK reconfiguration');
}finally{await rm(dir,{recursive:true,force:true});}
