import {createServer} from 'node:tls';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

// A private SMTP sink with TLS, no DNS lookup or outbound email.
export async function mailSink(){
 const tmp=await mkdtemp(join(tmpdir(),'poputi-smtp-')), cert=join(tmp,'cert.pem'), key=join(tmp,'key.pem'), messages=[], sockets=new Set();
 let server;
 try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost','-keyout',key,'-out',cert],{stdio:'ignore',timeout:10000});
  server=createServer({key:await readFile(key),cert:await readFile(cert)},socket=>{
   sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));
   const reply=line=>socket.write(line+'\r\n');
   let pending='',body=null,to='';
   reply('220 localhost isolated test SMTP');
   socket.setEncoding('utf8');
   socket.on('data',chunk=>{
    pending+=chunk;
    for(let i;(i=pending.indexOf('\r\n'))!==-1;){
     const line=pending.slice(0,i);pending=pending.slice(i+2);
     if(body!==null){
      if(line==='.') {const whole=body.join('\n'), split=whole.indexOf('\n\n'), headers=whole.slice(0,split), content=whole.slice(split+2);
       const text=/content-transfer-encoding: base64/i.test(headers)?Buffer.from(content,'base64').toString('utf8'):content;
       messages.push({to,body:text});body=null;reply('250 Captured locally');}
      else body.push(line);
     }else if(/^EHLO /i.test(line))reply('250-localhost\r\n250 AUTH PLAIN');
     else if(/^AUTH PLAIN /i.test(line))reply('235 Authenticated');
     else if(/^MAIL FROM:/i.test(line))reply('250 OK');
     else if(/^RCPT TO:/i.test(line)){to=line.match(/<([^>]+)>/)?.[1];reply('250 OK');}
     else if(/^DATA$/i.test(line)){body=[];reply('354 Continue');}
     else if(/^QUIT$/i.test(line)){reply('221 Bye');socket.end();}
     else reply('500 Unexpected command');
    }
   });
  });
  await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok)});
  return {env:{EMAIL_AUTH_ENABLED:'1',EMAIL_AUTH_SECRET:'isolated-test-key-only-never-use-in-production',SMTP_HOST:'127.0.0.1',SMTP_PORT:String(server.address().port),SMTP_SECURE:'1',SMTP_USER:'isolated',SMTP_PASSWORD:'testing-only',SMTP_FROM:'sender@example.test',NODE_EXTRA_CA_CERTS:cert},messages,
   async code(n=messages.length){
    for(let i=0;i<100&&!messages[n];i++)await delay(30);
    const code=messages[n]?.body.match(/(\d{6})/)?.[1];
    if(!code)throw Error('Missing local SMTP code');return code;
   },async close(){for(const socket of sockets)socket.destroy();await new Promise(ok=>server.close(ok));await rm(tmp,{recursive:true,force:true})}};
 }catch(e){server?.close();await rm(tmp,{recursive:true,force:true});throw e}
}
