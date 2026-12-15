import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,chmod,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {prepareBotCredentials,writeBotEnv,registerBotProviders,enableBotChannels,safeBotSetupFailure,normalizeVkGroupId} from '../deploy/configure-bots.mjs';

const calls=[],telegramToken='123456:'+'x'.repeat(35),vkToken='vk1.'+'y'.repeat(40);
const fetcher=async(url,options)=>{
 const method=new URL(url).pathname.split('/').at(-1);
 const body=options.body instanceof URLSearchParams?Object.fromEntries(options.body):JSON.parse(options.body);calls.push({method,body});
 const response={getMe:{is_bot:true,username:'poputi_fixture_bot'},getWebhookInfo:{url:'https://app.example.test/api/bots/webhook/telegram'},'groups.getCallbackConfirmationCode':{code:'confirmation'},'groups.getCallbackServers':{items:[{id:7,title:'PoPuti',url:'https://app.example.test/api/bots/webhook/vk'}]},'groups.getCallbackSettings':{events:{message_new:1}},'groups.setSettings':1}[method]??true;
 return new Response(JSON.stringify(method.startsWith('groups.')?{response}:{ok:true,result:response}));
};
const values=await prepareBotCredentials({telegramToken,vkToken,vkGroupId:'1234'},{fetcher});
assert.equal(values.TELEGRAM_BOT_USERNAME,'poputi_fixture_bot');assert.equal(values.VK_CONFIRMATION_CODE,'confirmation');assert.match(values.TELEGRAM_WEBHOOK_SECRET,/^[a-f0-9]{64}$/);assert.match(values.VK_CALLBACK_SECRET,/^[a-f0-9]{48}$/,'VK secret_key must fit the documented maximum of 50 characters');
assert(!calls.some(c=>c.method==='setWebhook'),'credential validation does not change callbacks');
await assert.rejects(prepareBotCredentials({telegramToken:'unsafe\nvalue'},{fetcher}),/format/);
await assert.rejects(prepareBotCredentials({vkToken,vkGroupId:'-1'},{fetcher}),/Invalid/);
for(const input of ['1234',1234,'  1234\n','https://vk.com/club1234','https://vk.ru/public1234/','m.vk.com/write-1234','https://vk.com/club1234?from=groups'])assert.equal(normalizeVkGroupId(input),'1234');
for(const input of ['0','-1','id1234','https://example.test/club1234','https://vk.com.evil.test/club1234','https://vk.com/alice','https://user:password@vk.com/club1234','https://vk.com:444/club1234'])assert.equal(normalizeVkGroupId(input),'');
const linkedCommunity=await prepareBotCredentials({vkToken,vkGroupId:'https://vk.com/club1234'},{fetcher});assert.equal(linkedCommunity.VK_GROUP_ID,'1234');assert.equal(calls.at(-1).body.group_id,'1234','provider receives only the canonical community ID');
for(const [fetcher,expected] of [
 [async()=>new Response(JSON.stringify({error:{error_code:5,error_msg:'PRIVATE '+vkToken,request_params:[{key:'access_token',value:vkToken}]}})),'groups.getCallbackConfirmationCode: api_5'],
 [async()=>new Response('PRIVATE '+vkToken,{status:401}),'groups.getCallbackConfirmationCode: http_401'],
 [async()=>{throw new DOMException('PRIVATE '+vkToken,'TimeoutError')},'groups.getCallbackConfirmationCode: timeout'],
 [async()=>{throw Error('https://api.vk.com/?access_token='+vkToken)},'groups.getCallbackConfirmationCode: network'],
 [async()=>new Response('PRIVATE '+vkToken),'groups.getCallbackConfirmationCode: invalid_response']
]){
 let failure;try{await prepareBotCredentials({vkToken,vkGroupId:'1234'},{fetcher})}catch(error){failure=error}
 assert(failure);assert.equal(safeBotSetupFailure(failure),expected);assert(!String(failure).includes(vkToken));assert(!safeBotSetupFailure(failure).includes(vkToken));
}
assert.equal(safeBotSetupFailure(Error('PRIVATE '+vkToken)),'unexpected_error');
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
 assert(calls.some(c=>c.method==='groups.setSettings'&&c.body.messages==='1'&&c.body.bots_capabilities==='1'&&c.body.bots_start_button==='1'),'VK keyboards and Start button must be enabled before activating callbacks');
 await chmod(file,0o644);await assert.rejects(writeBotEnv(file,values,backup),/private/);
 console.log('PASS: provider identity/permissions validation, protected env backup/atomic update, unrelated settings preserved, callback registration and idempotent VK reconfiguration');
}finally{await rm(dir,{recursive:true,force:true});}
