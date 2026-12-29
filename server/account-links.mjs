import {createHash,randomBytes} from 'node:crypto';

const providers=['max','vk','vkid_web'],TTL=5*60_000;
const digest=value=>createHash('sha256').update('po-puti:account-link:v1:'+value).digest('hex');
const normalize=raw=>typeof raw==='string'&&raw.length<=32?raw.trim().toUpperCase().replaceAll('-',''):'';
export function createAccountLinks({db,get,run,tx,clock,fail,unavailable,env=process.env}){
 const enabled=env.ACCOUNT_LINK_CODES_ENABLED==='true';
 db.exec(`CREATE TABLE IF NOT EXISTS account_link_codes(
  code_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target TEXT NOT NULL CHECK(target IN ('max','vk','vkid_web')),source_session_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,UNIQUE(user_id));
 CREATE INDEX IF NOT EXISTS account_link_codes_expiry ON account_link_codes(expires_at);
 CREATE TRIGGER IF NOT EXISTS account_link_code_logout AFTER DELETE ON sessions BEGIN
  DELETE FROM account_link_codes WHERE source_session_hash=OLD.token_hash;
 END;
 CREATE TRIGGER IF NOT EXISTS account_link_code_erasure AFTER INSERT ON account_deletions BEGIN
  DELETE FROM account_link_codes WHERE user_id=NEW.user_id;
 END;`);
 const targetEnabled=target=>enabled&&(target==='max'?!!env.MAX_BOT_TOKEN:target==='vk'?env.VK_MINIAPP_USER_AUTH_ENABLED==='true'&&!!env.VK_MINIAPP_USER_SECRET:target==='vkid_web'?env.VKID_WEB_AUTH_ENABLED==='true'&&env.VKID_WEB_AUTH_VISIBLE==='true':false);
 const deny=(status=401)=>{throw fail('Код недействителен, истёк или не подходит для этого способа входа. Создайте новый код в существующем профиле.',status)};
 const cleanup=()=>run('DELETE FROM account_link_codes WHERE expires_at<=?',clock());
 const valid=id=>{const user=get('SELECT id,role,blocked_at FROM users WHERE id=?',id);return user?.role==='user'&&user.blocked_at==null&&!unavailable(id)};
 const sessionValid=(id,hash)=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)&&!!get('SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires>?',hash,id,clock());
 const bound=(id,provider)=>!!get('SELECT 1 FROM mini_accounts WHERE user_id=? AND provider=?',id,provider);
 function requireUser(actor,sessionHash){if(!enabled)throw fail('Привязка по коду пока недоступна',404);if(!actor||!valid(actor.id)||!sessionValid(actor.id,sessionHash))deny(403);}
 function status(actor,sessionHash){
  requireUser(actor,sessionHash);
  return {providers:providers.map(provider=>({provider,linked:bound(actor.id,provider),available:targetEnabled(provider)}))};
 }
 function issue(actor,sessionHash,target,confirmed){
  requireUser(actor,sessionHash);
  if(!targetEnabled(target)||confirmed!==true)throw fail('Выберите способ входа и подтвердите создание кода',400);
  return tx(()=>{
   requireUser(actor,sessionHash);cleanup();
   if(bound(actor.id,target))throw fail('Этот способ входа уже привязан к профилю',409);
   const previous=get('SELECT created_at FROM account_link_codes WHERE user_id=?',actor.id);
   if(previous&&clock()-previous.created_at<3000)throw fail('Подождите несколько секунд перед созданием нового кода',429);
   run('DELETE FROM account_link_codes WHERE user_id=?',actor.id);
   const value=randomBytes(8).toString('hex').toUpperCase(),at=clock(),expiresAt=at+TTL;
   run('INSERT INTO account_link_codes VALUES(?,?,?,?,?,?)',digest(value),actor.id,target,sessionHash,at,expiresAt);
   return {code:value.match(/.{4}/g).join('-'),target,expiresAt};
  });
 }
 function revoke(actor,sessionHash){requireUser(actor,sessionHash);run('DELETE FROM account_link_codes WHERE user_id=?',actor.id);return {ok:true};}
 // Invoke ONLY in the same transaction that binds a proof of the destination
 // identity. Failed linking rolls back code consumption. Never use as a login
 // credential by itself.
 function consume(raw,provider){
  if(!targetEnabled(provider))deny();
  const code=normalize(raw);if(!/^[A-F0-9]{16}$/.test(code))deny();
  const key=digest(code),row=get('SELECT * FROM account_link_codes WHERE code_hash=? AND target=? AND expires_at>?',key,provider,clock());
  if(!row||!valid(row.user_id)||!sessionValid(row.user_id,row.source_session_hash)||bound(row.user_id,provider))deny();
  if(run('DELETE FROM account_link_codes WHERE code_hash=? AND expires_at>?',key,clock()).changes!==1)deny();
  return row.user_id;
 }
 return {enabled,targetEnabled,status,issue,revoke,consume,cleanup};
}
