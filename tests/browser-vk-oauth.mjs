import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {loopbackHttps} from './helpers/https.mjs';
import {vkOAuthFixture} from './helpers/vk-oauth-fixture.mjs';
const tls=await loopbackHttps();let app,browser;
try{
 app=await vkOAuthFixture(tls.base);tls.forwardTo(app.base);
 const driver=await app.api('/register',null,{username:'browser_oauth_driver',password:'browser_oauth_password'}),ride=await app.createRide(driver);await app.restart(ride.id);tls.forwardTo(app.base);
 const engine=process.env.BROWSER_ENGINE||'chromium';browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 // This trust exception is limited to a one-day self-signed loopback test cert.
 const context=await browser.newContext({ignoreHTTPSErrors:true}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://id.vk.com/authorize*',async route=>{const auth=new URL(route.request().url());assert.equal(auth.searchParams.get('scope'),'wall');assert(!auth.searchParams.has('code_verifier'));app.setChallenge(auth.searchParams.get('code_challenge'));const callback=new URL(tls.base+'/api/bots/vk/oauth/callback');callback.searchParams.set('state',auth.searchParams.get('state'));callback.searchParams.set('code',app.code);callback.searchParams.set('device_id','browser-device');await route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ru"><meta charset="utf-8"><a href="'+callback.href.replace(/&/g,'&amp;').replace(/"/g,'&quot;')+'">Разрешить публикации</a></html>'});});
 await page.goto(tls.base+'/vk-connect');await page.getByRole('button',{name:'Подключить ВКонтакте'}).click();
 await page.getByRole('link',{name:'Разрешить публикации'}).click();
 await page.getByText('Объявление опубликовано. Новые поездки будут появляться автоматически.',{exact:true}).waitFor({timeout:20000});assert.match(await page.getByRole('link',{name:'Открыть объявление ВКонтакте'}).getAttribute('href'),/^https:\/\/vk\.com\/wall-123456_\d+$/);
 const cookies=await context.cookies();assert(cookies.some(c=>c.name==='__Host-poputi_vk_oauth_flow'&&c.httpOnly&&c.secure&&c.sameSite==='Lax'));assert(!(await page.evaluate(()=>document.cookie)).includes('poputi_vk_oauth_flow'));
 assert.deepEqual(errors,[]);assert.equal(app.posts.size,1);console.log('PASS: real TLS browser connection page, CSP script, HttpOnly Lax cookie, PKCE redirect/callback and verified post link with isolated VK/DB');
}finally{if(browser)await browser.close();if(app)await app.stop();await tls.stop()}
