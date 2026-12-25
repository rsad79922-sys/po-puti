import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,statSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {prepareBonusKey} from '../deploy/prepare-bonus-key.mjs';
const dir=mkdtempSync(join(tmpdir(),'po-puti-bonus-key-')),env=join(dir,'env'),dbPath=join(dir,'db'),bak=join(dir,'env.backup');
let db;
try{
 db=new DatabaseSync(dbPath);const original='TEST_SETTING=unchanged\n# Other settings\n';writeFileSync(env,original,{mode:0o600});chmodSync(env,0o640); // Explicit fixture mode, independent of production umask 077.
 assert.equal(prepareBonusKey(env,dbPath,bak).created,true);
 const content=readFileSync(env,'utf8'),key=parseEnv(content).BONUS_PHONE_HMAC_KEY;
 assert.match(key,/^[0-9a-f]{64}$/);assert(content.startsWith(original));assert.equal(statSync(env).mode&0o777,0o640);assert.equal(parseEnv(readFileSync(bak+'.key','utf8')).BONUS_PHONE_HMAC_KEY,key);
 assert.equal(readFileSync(bak,'utf8'),original);assert.equal(statSync(bak).mode&0o777,0o600);
 assert.equal(prepareBonusKey(env,dbPath,join(dir,'second')).created,false);
 assert.equal(readFileSync(env,'utf8'),content);assert.equal(parseEnv(readFileSync(join(dir,'second.key'),'utf8')).BONUS_PHONE_HMAC_KEY,key);
 db.exec("CREATE TABLE bonus_key_guard(id INTEGER PRIMARY KEY,fingerprint TEXT); INSERT INTO bonus_key_guard VALUES(1,'existing')");
 writeFileSync(env,original);assert.throws(()=>prepareBonusKey(env,dbPath,join(dir,'third')),/restore it/);
 assert.equal(readFileSync(env,'utf8'),original);
 db.exec("DELETE FROM bonus_key_guard");chmodSync(env,0o600);
 assert.equal(prepareBonusKey(env,dbPath,join(dir,'private')).created,true);
 assert.equal(statSync(env).mode&0o777,0o600);
 console.log('BONUS_KEY_OK: persistent strong secret, original private settings backed up, no rotation on loss');
}finally{db?.close();rmSync(dir,{recursive:true,force:true})}
