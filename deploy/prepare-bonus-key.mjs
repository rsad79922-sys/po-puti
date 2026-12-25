/** Create a persistent private bonus identity key once, without changing unrelated settings. */
import {randomBytes,createHmac} from 'node:crypto';
import {lstatSync,readFileSync,openSync,writeFileSync,fchmodSync,fchownSync,fsyncSync,closeSync,renameSync,unlinkSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';

export function prepareBonusKey(envPath,dbPath,backupPath){
 const info=lstatSync(envPath);
 if(!info.isFile()||info.isSymbolicLink()||(info.mode&0o037)!==0)throw Error('Bonus key requires a private regular environment file');
 const original=readFileSync(envPath),values=parseEnv(original.toString('utf8')),key=values.BONUS_PHONE_HMAC_KEY;
 const db=new DatabaseSync(dbPath,{readOnly:true});let fingerprint=null;
 try{if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bonus_key_guard'").get())fingerprint=db.prepare('SELECT fingerprint FROM bonus_key_guard WHERE id=1').get()?.fingerprint??null}finally{db.close()}
 const backupSecret=secret=>{const out=openSync(backupPath+'.key','wx',0o600);try{writeFileSync(out,'BONUS_PHONE_HMAC_KEY='+secret+'\n');fsyncSync(out)}finally{closeSync(out)}};
 if(key!==undefined&&key.length>=32){
  if(fingerprint&&createHmac('sha256',key).update('po-puti:bonus-key-check:v1').digest('hex')!==fingerprint)throw Error('Existing bonus identity key mismatches the database; restore it rather than replacing it');
  backupSecret(key);return {created:false};
 }
 if(fingerprint||key!==undefined)throw Error('Existing bonus identity key is missing or invalid; restore it rather than replacing it');
 // Backup the original private configuration exclusively before changing it.
 const backup=openSync(backupPath,'wx',0o600);
 try{writeFileSync(backup,original);fsyncSync(backup)}finally{closeSync(backup)}
 const secret=randomBytes(32).toString('hex');backupSecret(secret);
 const next=join(dirname(envPath),'.bonus-env-'+randomBytes(12).toString('hex'));
 let fd;
 try{
  fd=openSync(next,'wx',0o600);fchownSync(fd,info.uid,info.gid);fchmodSync(fd,info.mode&0o777);
  writeFileSync(fd,Buffer.concat([original,Buffer.from((original.length&&original.at(-1)!==10?'\n':'')+'BONUS_PHONE_HMAC_KEY='+secret+'\n')]));
  fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(next,envPath);
 }catch(e){if(fd!==undefined)closeSync(fd);try{unlinkSync(next)}catch{}throw e}
 return {created:true};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(process.argv.length!==5)throw Error('Expected environment file, live database, private backup path');
 const result=prepareBonusKey(...process.argv.slice(2));
 console.log(result.created?'Bonus identity key initialized; original settings backed up.':'Existing bonus identity key retained.');
}
