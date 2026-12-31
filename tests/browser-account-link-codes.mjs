import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {DatabaseSync} from 'node:sqlite';
import {isolatedServer} from './helpers/server.mjs';
import {loopbackHttps} from './helpers/https.mjs';
const tls=await loopbackHttps(),vkKey='synthetic-code-link-vk',maxKey='synthetic-code-link-max';
let app,browser,db;
function launch(provider,id){
 const fields=provider==='vk'?new URLSearchParams({vk_user_id:String(id),vk_app_id:'54885524',vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:randomUUID()}):new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),query_id:randomUUID(),user:JSON.stringify({id,first_name:'Fixture MAX'})});
 fields.sort();if(provider==='vk')fields.set('sign',createHmac('sha256',vkKey).update(fields.toString()).digest('base64url'));
 else{const key=createHmac('sha256','WebAppData').update(maxKey).digest();fields.set('hash',createHmac('sha256',key).update([...fields].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));}
 return fields.toString()
}
try{
 app=await isolatedServer({PUBLIC_ORIGIN:tls.base,VK_MINIAPP_ORIGIN:tls.base,VK_MINIAPP_ID:'54885524',VK_MINIAPP_USER_AUTH_ENABLED:'true',VK_MINIAPP_USER_SECRET:vkKey,MAX_BOT_TOKEN:maxKey,ACCOUNT_LINK_CODES_ENABLED:'true',EMAIL_AUTH_ENABLED:'false'});
 tls.forwardTo(app.base);db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 const engine=process.env.BROWSER_ENGINE||'chromium';browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const newPage=async()=>{const ctx=await browser.newContext({viewport:{width:375,height:667},ignoreHTTPSErrors:true,serviceWorkers:'block'});const p=await ctx.newPage();p.setDefaultTimeout(20000);return p};
 const source=await newPage();await source.goto(tls.base+'/#/login');
 await source.locator('[data-action=account-tab][data-tab=register]').click();
 await source.locator('#reg-username').fill('link_fixture_browser');await source.locator('#reg-password').fill('fixture-password');
 await source.locator('#login-form [name=terms]').check();await source.locator('#login-form [type=submit]').click();await source.locator('#search-form').waitFor();
 const userId=db.prepare("SELECT id FROM users WHERE username='link_fixture_browser'").get().id;
 async function code(page,target){
  await page.goto(tls.base+'/#/profile');const form=page.locator('#account-link-code');await form.waitFor();
  assert.equal(await form.locator('select,input[type=checkbox]').count(),0);
  await form.locator('button[value='+target+']').click();
  const result=page.locator('[data-account-link-result]');await result.waitFor();
  assert.equal(await result.getByRole('link').getAttribute('href'),target==='max'?'https://max.ru/se1000013621_bot':'https://vk.ru/app54885524');
  assert.match(await result.innerText(),/У меня уже есть профиль/);
  const code=await page.getByLabel('Одноразовый код',{exact:true}).inputValue();assert.match(code,/^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);return code;
 }
 const maxCode=await code(source,'max');
 const max=await newPage();await max.goto(tls.base+'/#WebAppData='+encodeURIComponent(launch('max',4123)));
 const maxForm=max.locator('#mini-linkCode');await maxForm.waitFor();await maxForm.getByLabel('Вставьте код из другого профиля').fill(maxCode);assert.equal(await maxForm.locator('[name=linkConfirmed]').count(),0);await maxForm.getByRole('button').click();await max.locator('#search-form').waitFor();
 assert.equal(db.prepare("SELECT user_id FROM mini_accounts WHERE provider='max' AND external='4123'").get().user_id,userId);
 await source.bringToFront();await source.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await source.getByText('Привязано: MAX',{exact:true}).waitFor();
 assert.equal(await source.locator('[data-account-link-result]').count(),0);
 const vkCode=await code(max,'vk');
 const vk=await newPage(),host='https://vk.ru/code-link-fixture',payload=launch('vk',5123);
 await vk.route(host,r=>r.fulfill({contentType:'text/html; charset=utf-8',body:'<iframe title="VK Mini App" src="'+tls.base+'/vk-miniapp/?'+payload.replaceAll('&','&amp;')+'" width="500" height="800"></iframe>'}));
 await vk.route('**/vk-miniapp/bridge.js',r=>r.fulfill({contentType:'text/javascript; charset=utf-8',body:'window.vkBridge={send:async()=>({})}'}));
 await vk.route(new RegExp('^https://(?!127\\.0\\.0\\.1:|vk\\.ru/code-link-fixture)'),r=>r.abort());
 await vk.goto(host);const frame=vk.frameLocator('iframe'),vkForm=frame.locator('#mini-linkCode');await vkForm.waitFor();await vkForm.getByLabel('Вставьте код из другого профиля').fill(vkCode);await vkForm.locator('[name=linkConfirmed]').check();await vkForm.getByRole('button').click();await frame.locator('#search-form').waitFor();
 assert.equal(db.prepare("SELECT user_id FROM mini_accounts WHERE provider='vk' AND external='5123'").get().user_id,userId);
 assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,1);
 assert.equal(db.prepare('SELECT count(*) n FROM account_link_codes').get().n,0);
 console.log('PASS: browser PWA profile generates code to MAX, MAX profile generates code to VK iframe, all share the same user ID.');
}finally{db?.close();if(browser)await browser.close();if(app)await app.stop();await tls.stop()}
