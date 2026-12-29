import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';
const app=await isolatedServer(),db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));let browser;
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(app.base+'/#/profile');await page.locator('#login-form').waitFor();
 await page.locator('[data-action="account-tab"][data-tab="register"]').click();
 await page.locator('#reg-username').fill('vk_bonus_browser');await page.locator('#reg-password').fill('browser-test-passphrase');await page.locator('[name="terms"]').check();await page.locator('#login-form [type="submit"]').click();await page.locator('#search-form').waitFor();await page.goto(app.base+'/#/profile');await page.locator('#profile-form').waitFor();
 assert.equal(await page.locator('[data-section="vk-bonus"]').count(),0);
 db.prepare("UPDATE users SET role='admin' WHERE username='vk_bonus_browser'").run();
 await page.goto(app.base+'/admin');await page.getByRole('heading',{name:'Кабинет администратора',exact:true}).waitFor();
 await page.locator('[data-v3-action="admin-section"][data-section="vk-bonus"]').click();
 const form=page.locator('#vk-bonus-draft-form');await form.waitFor();
 assert.match(await page.locator('[data-vk-bonus-draft] .warning').textContent(),/Выключена/);
 for(const [name,value] of Object.entries({driver:'100',passenger:'100',budget:'1000',userCap:'100',driverCap:'100',startDate:'2026-12-29',endDate:'2027-01-10',routes:'Уфа → Нефтекамск',reason:'Проверка черновика'}))await form.locator('[name="'+name+'"]').fill(value);
 await form.locator('button[type="submit"]').click();await page.waitForFunction(()=>document.querySelector('#vk-bonus-draft-form [name="reason"]')?.value==='');
 assert.equal(db.prepare('SELECT budget FROM vk_bonus_draft').get().budget,1000);
 assert.equal(db.prepare('SELECT count(*) n FROM bonus_awards').get().n,0);
 assert.equal(await form.locator('[name="budget"]').inputValue(),'1000');
 assert.deepEqual(errors,[]);
 console.log('VK_BONUS_DRAFT_BROWSER_OK: admin-only web tab and draft editor, no award');
}finally{if(browser)await browser.close();db.close();await app.stop()}
