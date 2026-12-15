import assert from 'node:assert/strict';
import {prepareCommunityPublicationCredentials,telegramPublicationTarget,vkWallUserToken,safePublicationSetupFailure} from '../deploy/configure-community-publications.mjs';
import {communityPublicationTransport,publicationConfiguration} from '../server/community-publications-transport.mjs';
const token='12345:'+'t'.repeat(35),wallToken='vk1.a.'+'s'.repeat(40),calls=[];
const fetcher=async(url,options)=>{
 const method=new URL(url).pathname.split('/').at(-1),tg=new URL(url).hostname==='api.telegram.org';
 const body=tg?JSON.parse(options.body):Object.fromEntries(options.body);calls.push({method,body});
 const result={getMe:{id:12345,is_bot:true,username:'poputi_fixture_bot'},getChat:{id:-100987654,type:'channel',username:'poputi_fixture_channel'},getChatMember:{status:'administrator',can_post_messages:true,can_edit_messages:true},'users.get':[{id:123}],'account.getAppPermissions':8192,'groups.getById':{groups:[{id:244253179,is_admin:1}]},'wall.get':{items:[]}}[method];
 return new Response(JSON.stringify(tg?{ok:true,result}:{response:result}));
};
for(const target of ['@poputi_fixture_channel','https://t.me/poputi_fixture_channel','t.me/poputi_fixture_channel/123'])assert.equal(telegramPublicationTarget(target),'@poputi_fixture_channel');
for(const target of ['https://t.me.evil.test/poputi_fixture_channel','https://t.me/+privateInvite','https://user:password@t.me/poputi_fixture_channel','12345'])assert.equal(telegramPublicationTarget(target),'');
const telegram=await prepareCommunityPublicationCredentials('telegram',{telegramToken:token,telegramTarget:'https://t.me/poputi_fixture_channel'},{fetcher});assert.equal(telegram.target,'-100987654');assert.equal(telegram.publicUrl,'https://t.me/poputi_fixture_channel');
const vk=await prepareCommunityPublicationCredentials('vk',{vkWallToken:wallToken,vkGroupId:'https://vk.com/club244253179'},{fetcher});assert.equal(vk.target,'-244253179');assert.equal(vk.values.VK_WALL_TOKEN,wallToken);
assert.equal(vkWallUserToken('https://oauth.vk.com/blank.html#access_token='+wallToken+'&expires_in=0&user_id=123'),wallToken);
assert.equal(vkWallUserToken('https://evil.test/blank.html#access_token='+wallToken),'');
assert(!calls.some(c=>['wall.post','sendMessage','wall.edit','editMessageText'].includes(c.method)),'permission preflight never posts test content');
const noAdmin=async(url,options)=>new URL(url).pathname.endsWith('/getChatMember')?new Response(JSON.stringify({ok:true,result:{status:'member'}})):fetcher(url,options);
await assert.rejects(prepareCommunityPublicationCredentials('telegram',{telegramToken:token,telegramTarget:'@poputi_fixture_channel'},{fetcher:noAdmin}),e=>safePublicationSetupFailure(e)==='telegram_post_and_edit_admin_rights_required');
const communityToken=async()=>new Response(JSON.stringify({error:{error_code:27,error_msg:'PRIVATE '+wallToken,request_params:[{key:'access_token',value:wallToken}]}}));
await assert.rejects(prepareCommunityPublicationCredentials('vk',{vkWallToken:wallToken,vkGroupId:'244253179'},{fetcher:communityToken}),e=>safePublicationSetupFailure(e)==='vk_wall_requires_user_authorization'&&!String(e).includes(wallToken));
const noWall=async(url,options)=>new URL(url).pathname.endsWith('/account.getAppPermissions')?new Response(JSON.stringify({response:1})):fetcher(url,options);
await assert.rejects(prepareCommunityPublicationCredentials('vk',{vkWallToken:wallToken,vkGroupId:'244253179'},{fetcher:noWall}),e=>safePublicationSetupFailure(e)==='vk_wall_scope_required');
const noEditor=async(url,options)=>new URL(url).pathname.endsWith('/groups.getById')?new Response(JSON.stringify({response:{groups:[{id:244253179,is_admin:0}]}})):fetcher(url,options);
await assert.rejects(prepareCommunityPublicationCredentials('vk',{vkWallToken:wallToken,vkGroupId:'244253179'},{fetcher:noEditor}),e=>safePublicationSetupFailure(e)==='vk_community_admin_rights_required');
const cfg=publicationConfiguration({PUBLIC_ORIGIN:'https://app.example.test',...telegram.values,...vk.values});assert(cfg.telegram.ready&&cfg.vk.ready);assert.equal(cfg.vk.target,'-244253179');
const rate=communityPublicationTransport({env:{TELEGRAM_BOT_TOKEN:token},fetcher:async()=>new Response(JSON.stringify({ok:false,error_code:429,parameters:{retry_after:42}}),{status:429})});
assert.deepEqual(await rate.create({platform:'telegram',target:'-100987654',id:'a'.repeat(32)},{text:'ride',buttons:[]}),{ok:false,code:'api_429',retry:true,throttle:true,ambiguous:false,retryAfter:42});
for(const [syscall,ambiguous] of [['connect',false],['read',true]]){
 const broken=communityPublicationTransport({env:{TELEGRAM_BOT_TOKEN:token},fetcher:async()=>{throw Object.assign(Error('PRIVATE '+token),{cause:{code:'ETIMEDOUT',syscall}})}});
 const result=await broken.create({platform:'telegram',target:'-100987654',id:'a'.repeat(32)},{text:'ride',buttons:[]});assert.equal(result.ambiguous,ambiguous);assert(!JSON.stringify(result).includes(token));
}
assert.equal(safePublicationSetupFailure(Error('PRIVATE '+wallToken)),'publication_configuration_failed');
console.log('PASS: publishing preflight checks Telegram community/admin edit roles, VK user authorization/wall scope/community ownership, target normalization, safe errors and API retry-after without test publications');
