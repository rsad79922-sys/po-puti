import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {isolatedServer} from './helpers/server.mjs';

// Production must never permit password-only registration, even on an empty
// database with missing SMTP credentials before the first activation.
const app=await isolatedServer({PUBLIC_ORIGIN:'https://vputipoputka.ru',EMAIL_AUTH_ENABLED:'0',SMTP_HOST:'',SMTP_USER:'',SMTP_PASSWORD:'',EMAIL_AUTH_SECRET:''});
try{
 const config=await fetch(app.base+'/api/email-auth/config');
 assert.deepEqual(await config.json(),{emailAuth:false,emailRequired:true});
 const legacy=await fetch(app.base+'/api/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'legacy_bypass',password:'isolated-password',clientVersion:5,termsAccepted:true})});
 assert.equal(legacy.status,503);
 const db=new DatabaseSync(join(app.dir,'po-puti.sqlite'),{readOnly:true});
 try{assert.equal(db.prepare('SELECT id FROM users WHERE username=?').get('legacy_bypass'),undefined)}finally{db.close()}
 console.log('PASS: production blocks legacy signup before first SMTP activation');
}finally{await app.stop()}
