// Isolated, short-lived, write-only HTTPS transfer. No site or API configuration changes.
import https from 'node:https';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {collectOriginal,expectedSHA,expectedBytes} from './receive-original-apk-once.mjs';
process.umask(0o077);
if(process.getuid()!==0)throw Error('Protected receiver only');
const root='/var/lib/po-puti-rustore-builds',destination=root+'/owner-provided-original.apk';
const cert='/etc/letsencrypt/live/vputipoputka.ru/';
let busy=false,done=false;
const server=https.createServer({key:await readFile(cert+'privkey.pem'),cert:await readFile(cert+'fullchain.pem'),minVersion:'TLSv1.2'},async(req,res)=>{
 if(req.method==='GET'&&req.url==='/status'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ready:!done,busy,sha256:expectedSHA,bytes:expectedBytes}));return}
 if(req.method!=='POST'||req.url!=='/original/'+expectedSHA){res.writeHead(404);res.end();return}
 if(busy||done){res.writeHead(409);res.end();return}
 if(req.headers['content-length']!==String(expectedBytes)){res.writeHead(413);res.end();return}
 busy=true;let temporary;
 try{
  const bytes=await collectOriginal(req);
  try{const prior=await readFile(destination);if(createHash('sha256').update(prior).digest('hex')!==expectedSHA)throw Error('Existing original differs; preserved')}
  catch(error){if(error.code!=='ENOENT')throw error;temporary=destination+'.'+randomUUID()+'.next';await writeFile(temporary,bytes,{mode:0o600,flag:'wx'});await rename(temporary,destination);temporary=null}
  await writeFile(root+'/owner-provided-original.json',JSON.stringify({source:'owner-library',apkSHA256:expectedSHA,bytes:expectedBytes,activeStoreEquivalent:false})+'\n',{mode:0o600});
  done=true;res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify({stored:true,apkSHA256:expectedSHA,bytes:expectedBytes}));
  server.close();clearTimeout(expiry);
 }catch{res.writeHead(422);res.end('Exact original APK verification failed');}
 finally{busy=false;if(temporary)await unlink(temporary).catch(()=>{})}
});
server.maxConnections=2;server.requestTimeout=120000;server.headersTimeout=15000;server.keepAliveTimeout=1000;
const expiry=setTimeout(()=>{server.closeAllConnections();server.close();process.exitCode=0},10*60*1000);
server.on('error',()=>{clearTimeout(expiry);console.error('ISOLATED_HTTPS_RECEIVER_FAILED');process.exitCode=1});
server.listen(8443,'0.0.0.0',()=>console.log('ISOLATED_HTTPS_RECEIVER_READY:8443'));
