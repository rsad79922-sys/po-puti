import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
const engine=process.env.BROWSER_ENGINE||'chromium';
const browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
const base='https://api.vputipoputka.ru/vk-miniapp/',payload='vk_app_id=54885524&vk_user_id=1234&vk_ts=1800000000&sign=synthetic',script=await readFile(new URL('../server/vk-user-probe-client.js',import.meta.url),'utf8');
try{
 const ctx=await browser.newContext({serviceWorkers:'block'}),p=await ctx.newPage();let calls=0;const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(!u.href.startsWith(base))return r.abort();
  if(u.pathname==='/vk-miniapp/')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<button id="verify" disabled>Проверить запуск</button><p id="result"></p><script src="bridge.js"></script><script src="user-probe.js"></script>'});
  if(u.pathname==='/vk-miniapp/bridge.js')return r.fulfill({contentType:'text/javascript; charset=utf-8',body:'window.vkBridge={send:async(m)=>m==="VKWebAppInit"?{}:'+JSON.stringify(Object.fromEntries(new URLSearchParams(payload)))+'};'});
  if(u.pathname==='/vk-miniapp/user-probe.js')return r.fulfill({contentType:'text/javascript; charset=utf-8',body:script});
  if(u.pathname==='/vk-miniapp/user-probe'){
   calls++;assert.equal(r.request().method(),'POST');assert.equal(r.request().postDataJSON().initData,payload);
   assert(!r.request().headers().cookie);return r.fulfill({contentType:'application/json',body:'{"ok":true}'});
  }
  return r.abort();
 });
 await p.goto(base+'?'+payload);
 try{await p.getByText('ВКонтакте подтвердил подписанный запуск. Аккаунт не создан.').waitFor({timeout:10000})}catch(e){console.error('Probe result:',await p.locator('#result').textContent(),'calls:',calls,'errors:',errors);throw e}
 assert.equal(calls,1);assert.equal(p.url(),base);assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0);
 await p.goto(base);await p.getByText('ВКонтакте подтвердил подписанный запуск. Аккаунт не создан.').waitFor();assert.equal(calls,2);
 console.log('PASS: automatic, read-only browser probe with query and VK Bridge fallback');
}finally{await browser.close()}
