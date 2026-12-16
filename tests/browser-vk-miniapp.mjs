import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {loopbackHttps} from './helpers/https.mjs';
import {vkOAuthFixture} from './helpers/vk-oauth-fixture.mjs';
const tls=await loopbackHttps();let app,browser;
try{
 app=await vkOAuthFixture(tls.base,{miniApp:true});tls.forwardTo(app.base);
 const driver=await app.api('/register',null,{username:'mini_browser_driver',password:'isolated_fixture_password'}),ride=await app.createRide(driver);await app.restart(ride.id);tls.forwardTo(app.base);
 const engine=process.env.BROWSER_ENGINE||'chromium';browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 // This trust exception covers only this one-day loopback fixture certificate.
 const context=await browser.newContext({ignoreHTTPSErrors:true}),page=await context.newPage(),errors=[],logs=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>logs.push(m.text()));
 // Only the external VK host grant is simulated; the HTTPS server, CSP, UI,
 // credential validation, database and shared publication worker are real.
 await page.route('**/vk-miniapp/bridge.js',r=>r.fulfill({contentType:'text/javascript',body:'window.vkBridge={send:async(method,options)=>{if(method==="VKWebAppInit")return {};if(method!=="VKWebAppGetAuthToken"||options.app_id!==54885524||options.scope!=="wall")throw Error("Unexpected grant");return '+JSON.stringify({access_token:app.token,expires:Math.floor(Date.now()/1000)+3600})+'}};'}));
 await page.goto(tls.base+'/vk-miniapp/');await page.getByRole('button',{name:'Подключить публикации',exact:true}).click();
 await page.getByText('Объявление опубликовано. Новые поездки будут появляться автоматически.',{exact:true}).waitFor({timeout:20000});
 const postLink=page.getByRole('link',{name:'Открыть объявление ВКонтакте'});assert.match(await postLink.getAttribute('href'),/^https:\/\/vk\.com\/wall-123456_\d+$/);assert.equal(app.posts.size,1);
 assert(!JSON.stringify(logs).includes(app.token));assert(!(await page.locator('body').innerText()).includes(app.token));assert(!page.url().includes(app.token));assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
 await page.reload();await page.getByText('Объявление опубликовано. Новые поездки будут появляться автоматически.',{exact:true}).waitFor();assert.equal(app.posts.size,1);assert.equal(await page.getByRole('button',{name:'Подключить публикации',exact:true}).isVisible(),false);
 assert.deepEqual(errors,[]);console.log('PASS: existing Mini App HTTPS browser grant, CSP, actual shared worker, safe UI and reload recovery without duplicate permission/post');
}finally{if(browser)await browser.close();if(app)await app.stop();await tls.stop()}
