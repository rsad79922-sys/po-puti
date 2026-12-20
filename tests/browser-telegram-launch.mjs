import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';
import {loopbackHttps} from './helpers/https.mjs';

const target='https://t.me/POPUTI_TELEGRAM_BOT';
const tls=await loopbackHttps(),app=await isolatedServer({PUBLIC_ORIGIN:tls.base});
tls.forwardTo(app.base);
let browser;
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']}:{})});
 for(const width of [320,390,1280]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',ignoreHTTPSErrors:true});
  let visits=0;
  await context.route(url=>url.href===target,route=>{visits++;return route.fulfill({body:'Telegram launch fixture'})});
  const page=await context.newPage();
  await page.goto(tls.base);
  await page.locator('#login-form').waitFor();
  const link=page.getByRole('link',{name:'Открыть чат в Telegram'});
  assert.equal(await link.getAttribute('href'),target);
  assert.equal(await page.getByRole('link',{name:'Открыть в MAX'}).getAttribute('href'),'https://max.ru/se1000013621_bot');
  assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  assert.equal(visits,0,'Telegram must open only after a click');
  const box=await link.boundingBox(), buttons=await page.getByRole('button',{name:'Уведомления',exact:true}).first().boundingBox();
  assert(box && buttons && box.x>=0 && box.x+box.width<=buttons.x && buttons.x+buttons.width<=width);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  await page.locator('#reg-username').fill('unsaved_login');
  const popupPromise=page.waitForEvent('popup');
  await link.click();
  const popup=await popupPromise;
  await popup.waitForURL(target);
  assert.equal(visits,1);
  assert.equal(await page.locator('#reg-username').inputValue(),'unsaved_login');
  await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Поиск',exact:true}).click();
  await page.locator('#search-form').waitFor();
  await link.waitFor();
  await context.close();
 }
 for(const fragment of ['#tgWebAppVersion=9.0&tgWebAppPlatform=ios','#/search?tgWebAppVersion=9.0&tgWebAppPlatform=ios']){
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',ignoreHTTPSErrors:true});
  const page=await context.newPage();
  const link=page.getByRole('link',{name:'Открыть чат в Telegram'});
  await page.goto(tls.base+fragment);
  await page.getByRole('navigation',{name:'Основная навигация'}).waitFor();
  assert.equal(await link.count(),0,'no Telegram link inside the Mini App');
  await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Поиск',exact:true}).click();
  await page.locator('#search-form').waitFor();
  assert.equal(await link.count(),0,'hash navigation must not reveal the Telegram link');
  await page.reload();
  await page.getByRole('navigation',{name:'Основная навигация'}).waitFor();
  assert.equal(await link.count(),0,'reload after hash navigation keeps the Mini App context');
  const ordinaryTab=await context.newPage();
  await ordinaryTab.goto(tls.base);
  await ordinaryTab.getByRole('link',{name:'Открыть чат в Telegram'}).waitFor();
  await context.close();
 }
 console.log('PASS: Telegram opens on click at 320, 390 and 1280px; login state and guest search preserved; link hidden inside Telegram after navigation and reload.');
}finally{await browser?.close();await app.stop();await tls.stop()}
