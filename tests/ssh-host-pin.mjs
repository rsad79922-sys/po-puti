import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile,stat,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawnSync} from 'node:child_process';
const dir=await mkdtemp(join(tmpdir(),'po-puti-ssh-pin-'));
try{
 const key=join(dir,'host');
 let r=spawnSync('ssh-keygen',['-q','-t','rsa','-b','2048','-N','','-f',key]);assert.equal(r.status,0);
 const fingerprint=spawnSync('ssh-keygen',['-lf',key+'.pub','-E','sha256'],{encoding:'utf8'}).stdout.split(' ')[1];
 const pin=join(dir,'pin');await writeFile(pin,fingerprint+'\n');
 const bin=join(dir,'bin');await mkdir(bin);
 await writeFile(join(bin,'ssh-keyscan'),'#!/bin/sh\nport=22\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -p ]; then shift; port=$1; fi; shift; done\nprintf "%s\\n" "$port" >> "$MOCK_SCAN_LOG"\nif [ "$port" = 22 ] && [ "${MOCK_BLOCK_22:-}" = 1 ]; then exit 1; fi\nif [ "$port" = 22 ]; then printf "test-host "; else printf "[test-host]:%s " "$port"; fi\ncat "$MOCK_PUBLIC_KEY"\n',{mode:0o700});
 const env={...process.env,PATH:bin+':'+process.env.PATH,DEPLOY_HOST:'test-host',DEPLOY_PORT:'22',DEPLOY_KEY:'test-private-fixture',MOCK_PUBLIC_KEY:key+'.pub',MOCK_SCAN_LOG:join(dir,'scans')};
 const out=join(dir,'verified');r=spawnSync('bash',['deploy/prepare-ssh.sh',out,pin],{env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/SSH_HOST_PIN_VERIFIED/);assert.equal((await stat(out+'/key')).mode&0o077,0);
 assert.match(await readFile(out+'/known_hosts','utf8'),/^test-host ssh-rsa /);
 assert.equal((await readFile(out+'/port','utf8')).trim(),'22');
 const alternate=join(dir,'alternate');r=spawnSync('bash',['deploy/prepare-ssh.sh',alternate,pin],{env:{...env,MOCK_BLOCK_22:'1'},encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 assert.equal((await readFile(alternate+'/port','utf8')).trim(),'2233');assert.match(await readFile(alternate+'/known_hosts','utf8'),/^\[test-host\]:2233 ssh-rsa /);
 assert.doesNotMatch(r.stdout+r.stderr,/test-private-fixture/);
 await writeFile(env.MOCK_SCAN_LOG,'');
 await writeFile(pin,'SHA256:'+'A'.repeat(43)+'\n');const refused=join(dir,'refused');
 r=spawnSync('bash',['deploy/prepare-ssh.sh',refused,pin],{env,encoding:'utf8'});assert.notEqual(r.status,0);assert.match(r.stderr,/fingerprint mismatch/);
 await assert.rejects(stat(refused+'/known_hosts'));
 assert.equal(await readFile(env.MOCK_SCAN_LOG,'utf8'),'22\n','a changed host key must never trigger fallback');
 console.log('PASS: owner-verified SSH fingerprint accepted, changed key refused, private runner files');
}finally{await rm(dir,{recursive:true,force:true})}
