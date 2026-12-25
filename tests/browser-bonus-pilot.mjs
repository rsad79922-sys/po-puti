import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';
const app=await isolatedServer();let browser;
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']}:{})});
 const ctx=await browser.newContext({geolocation:{latitude:56.85225,longitude:53.19862,accuracy:50},permissions:['geolocation']});
 const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const initial=await page.goto(app.base);assert.equal(initial.headers()['permissions-policy'],'camera=(), microphone=(), geolocation=(self)');
 await page.locator('[data-action="account-tab"][data-tab="register"]').click();
 await page.locator('#reg-username').fill('bonus_browser');await page.locator('#reg-password').fill('test-'+crypto.randomUUID());await page.locator('[name=terms]').check();await page.locator('#login-form button[type=submit]').click();
 await page.locator('[data-bonus-action="locate"]').waitFor();
 await page.locator('#search-to').fill('Нефтекамск');
 await page.locator('[data-bonus-action="locate"]').click();
 await page.waitForFunction(()=>document.querySelector('[data-bonus-panel]')?.textContent.includes('Ижевск'));
 assert.equal(await page.locator('#search-from').inputValue(),'Ижевск');
 assert.equal(await page.locator('#search-to').inputValue(),'Нефтекамск');
 await page.goto(app.base+'/#/profile');
 await page.locator('[data-bonus-action="decline"]').waitFor();await page.locator('[data-bonus-action="decline"]').click();
 await page.waitForFunction(()=>document.querySelector('[data-bonus-panel]')?.textContent.includes('Разрешить геолокацию'));
 await page.locator('a[href="#/bonuses"]').click();
 await page.getByText('Сейчас акция выключена.').waitFor();
 assert(await page.getByText('Начислений пока нет.').isVisible());
 assert(!await page.locator('[data-bonus-action=verify]').count());
 assert.deepEqual(errors,[]);
 console.log('BONUS_BROWSER_OK: registration, voluntary consent, city prefill, opt-out, inactive campaign, empty balance');
}finally{if(browser)await browser.close();await app.stop()}
