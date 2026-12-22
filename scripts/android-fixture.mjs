// Disposable backend/SMTP for Android instrumentation. Never binds a public interface.
import {createServer} from 'node:https';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {isolatedServer} from '../tests/helpers/server.mjs';
import {mailSink} from '../tests/helpers/smtp.mjs';
const directory=await mkdtemp(join(tmpdir(),'poputi-android-fixture-'));
const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost','-keyout',key,'-out',cert],{stdio:'ignore',timeout:10000});
const mail=await mailSink(),app=await isolatedServer({...mail.env,APP_ORIGINS:'https://localhost'});
await mkdir('out/fixture',{recursive:true});
await writeFile('out/fixture/ca.pem',await readFile(cert));
const server=createServer({key:await readFile(key),cert:await readFile(cert)},async(req,res)=>{
 try{
  const target=new URL(req.url,'https://localhost');
  if(req.method==='GET'&&target.pathname==='/__test/mail'){
   const email=target.searchParams.get('email');let index=-1;
   for(let retry=0;retry<100;retry++){
    index=mail.messages.findLastIndex(m=>m.to===email);if(index>=0)break;
    await new Promise(r=>setTimeout(r,30));
   }
   if(index<0)throw Error();
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({code:await mail.code(index)}));return;
  }
  if(!req.url.startsWith('/api/')){res.writeHead(404);res.end();return}
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024)throw Error();chunks.push(chunk)}
  const headers={'content-type':'application/json',origin:'https://localhost'};
  if(req.headers.authorization)headers.authorization=req.headers.authorization;
  const r=await fetch(app.base+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks),signal:AbortSignal.timeout(15000)});
  res.writeHead(r.status,{'content-type':'application/json'});res.end(await r.text());
 }catch{res.writeHead(500);res.end('{"error":"Isolated Android fixture failed"}')}
});
await new Promise((ok,no)=>{server.once('error',no);server.listen(19088,'127.0.0.1',ok)});
await writeFile('out/fixture/ready','ready\n');console.log('ANDROID_ISOLATED_HTTPS_FIXTURE_READY');
let stopping=false;
async function stop(){if(stopping)return;stopping=true;server.closeAllConnections();await new Promise(r=>server.close(r));await app.stop();await mail.close();await rm(directory,{recursive:true,force:true});process.exit(0)}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
