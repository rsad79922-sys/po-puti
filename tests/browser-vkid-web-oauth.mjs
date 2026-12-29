import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {chromium,webkit} from 'playwright';
import {createVkIdWeb} from '../server/vkid-web.mjs';
import {loopbackHttps} from './helpers/https.mjs';
import {isolatedServer} from './helpers/server.mjs';

const tls=await loopbackHttps(),origin=tls.base,
 env={PUBLIC_ORIGIN:origin,VKID_WEB_AUTH_ENABLED:'true',VKID_WEB_CLIENT_ID:'1234567890',VKID_WEB_REDIRECT_URI:origin+'/vkid-web/callback'};
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT,salt TEXT,hash TEXT,name TEXT,role TEXT,created INTEGER,blocked_at INTEGER);
 CREATE TABLE mini_accounts(provider TEXT,external TEXT,user_id TEXT,PRIMARY KEY(provider,external),UNIQUE(provider,user_id));
 CREATE TABLE privacy_consents(user_id TEXT,category TEXT,version TEXT,granted INTEGER,updated_at INTEGER,PRIMARY KEY(user_id,category));`);
const get=(sql,...args)=>db.prepare(sql).get(...args),run=(sql,...args)=>db.prepare(sql).run(...args);
const tx=fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
run("INSERT INTO users VALUES('existing','driver','salt','password','Old profile','user',0,NULL)");
let challenge='',state='',vkId=41;
const web=createVkIdWeb({env,get,run,tx,fail:(message,status)=>Object.assign(Error(message),{status}),unavailable:()=>false,byEmail:()=>null,hash:async p=>p,policy:()=>'terms-v8',
 actorOf:req=>{const x=String(req.headers.cookie||'').match(/(?:^|; )poputi_session_v3=([\w-]+)/)?.[1];return x?get('SELECT * FROM users WHERE id=?',x):null;},
 logIn:(u,req,res)=>{res.setHeader('set-cookie','poputi_session_v3='+u.id+'; Path=/; HttpOnly; Secure; SameSite=Strict');return {user:{id:u.id,role:u.role},token:'must-not-return'};},
 fetchImpl:async(url,options)=>{
  const u=new URL(url);assert.equal(u.origin,'https://id.vk.com');assert.equal(options.method,'POST');
  if(u.pathname==='/oauth2/auth'){
   assert.equal(u.searchParams.get('state'),state);assert.equal(createHash('sha256').update(u.searchParams.get('code_verifier')).digest('base64url'),challenge);
   return new Response(JSON.stringify({access_token:'synthetic-access',token_type:'Bearer',expires_in:3600,state,user_id:vkId,scope:'vkid.personal_info'}),{status:200});
  }
  assert.equal(u.pathname,'/oauth2/user_info');return new Response(JSON.stringify({user:{user_id:String(vkId),email:'ignore-me@example.test'}}),{status:200});
 }});
const server=createServer(async(req,res)=>{
 const send=(res,value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 try{
  const result=await web.handle(req,res,new URL(req.url,'http://localhost'),{rate(){},send,readBody:async req=>{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString());}});
  if(!result){res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><h1>Fixture PWA</h1><a href="/vkid-web/start">Start VK ID</a>');}
 }catch(e){send(res,{error:e.message},e.status||500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
tls.forwardTo('http://127.0.0.1:'+server.address().port);
let browser,realApp;
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 // Only a test browser redirect is mocked; all first-party pages and cookies are real.
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());return u.origin===origin?route.fallback():route.abort();
 });
 // Playwright routing cannot intercept a redirected outbound request reliably.
 // Use the real start response/cookie but convert its synthetic redirect to a
 // browser navigation so the next fake provider page can be fulfilled offline.
 await page.route(origin+'/vkid-web/start',async route=>{
  const response=await route.fetch({maxRedirects:0});
  assert.equal(response.status(),303);
  const headers=response.headers(),target=headers.location;
  return route.fulfill({status:200,headers:{'content-type':'text/html; charset=utf-8','set-cookie':headers['set-cookie']},body:'<!doctype html><meta http-equiv="refresh" content="0;url='+target.replaceAll('&','&amp;')+'">'});
 });
 await page.route(/^https:\/\/id\.vk\.com\/authorize\?.*$/,route=>{
  const params=new URL(route.request().url()).searchParams;
  state=params.get('state');challenge=params.get('code_challenge');assert.equal(params.get('scope'),'vkid.personal_info');
  const target=env.VKID_WEB_REDIRECT_URI+'?'+new URLSearchParams({code:'synthetic-code',state,device_id:'synthetic-device'});
  return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><script>location.replace('+JSON.stringify(target)+')</script>'});
 });
 await page.goto(origin+'/');await page.getByText('Start VK ID').click();
 try{await page.getByRole('button',{name:'Создать профиль',exact:true}).waitFor({timeout:8000})}catch(e){console.error(new URL(page.url()).origin+new URL(page.url()).pathname,await page.locator('body').innerText().catch(()=>''),errors);throw e}
 assert.equal(new URL(page.url()).pathname,'/vkid-web/finish');assert(!page.url().includes('code='));
 assert.equal(get("SELECT count(*) n FROM mini_accounts WHERE provider='vkid_web'").n,0);
 const form=page.locator('form[data-action=create]');assert.equal(await form.locator('[name=consent]').isChecked(),false);
 await form.locator('[name=consent]').check();await form.locator('[name=terms]').check();await form.getByRole('button').click();
 await page.getByRole('heading',{name:'Fixture PWA'}).waitFor();
 const id=get("SELECT user_id FROM mini_accounts WHERE provider='vkid_web' AND external='41'").user_id;
 const cookies=await context.cookies();assert(cookies.some(c=>c.name==='poputi_session_v3'&&c.httpOnly&&c.secure&&c.sameSite==='Strict'));
 assert.equal(await page.evaluate(()=>localStorage.getItem('po-puti-access-v2')),null);
 assert.match(await page.evaluate(()=>localStorage.getItem('po-puti-cookie-session-v1')),/^cookie:/);
 // Start from an ordinary authenticated web profile: strict session cookie may
 // be excluded on callback navigation but must be present on final same-site POST.
 await context.clearCookies();await context.addCookies([{name:'poputi_session_v3',value:'existing',url:origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
 vkId=42;await page.goto(origin+'/');await page.getByText('Start VK ID').click();
 const bind=page.locator('form[data-action=linkCurrent]');
 await bind.waitFor();await bind.locator('[name=consent]').check();await bind.getByRole('button').click();
 await page.getByRole('heading',{name:'Fixture PWA'}).waitFor();
 assert.equal(get("SELECT user_id FROM mini_accounts WHERE provider='vkid_web' AND external='42'").user_id,'existing');
 assert.notEqual(id,'existing');assert.deepEqual(errors,[]);
 await context.close();
 // Real existing PWA, flag off and then configured on; all external auth links are not followed.
 realApp=await isolatedServer({...env,VKID_WEB_AUTH_ENABLED:''});
 tls.forwardTo(realApp.base);
 const standard=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'}),pwa=await standard.newPage();
 await pwa.goto(origin);await pwa.locator('#login-form').waitFor();
 assert.equal(await pwa.getByRole('link',{name:'Войти через VK ID'}).count(),0);
 await realApp.stop();realApp=await isolatedServer(env);tls.forwardTo(realApp.base);
 await pwa.reload();await pwa.getByRole('link',{name:'Войти через VK ID'}).waitFor();
 assert.equal(await pwa.getByRole('link',{name:'Войти через VK ID'}).getAttribute('href'),'/vkid-web/start');
 await pwa.evaluate(()=>sessionStorage.setItem('po-puti-max-launch','1'));await pwa.reload();await pwa.locator('#login-form').waitFor();
 assert.equal(await pwa.getByRole('link',{name:'Войти через VK ID'}).count(),0,'MAX does not show ordinary VK ID login');
 await standard.close();
 console.log('PASS: VK ID browser callback, Lax transaction cookie, Strict first-party session, current profile link and off-hidden/on-visible PWA button');
}finally{if(realApp)await realApp.stop();if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));await tls.stop();db.close();}
