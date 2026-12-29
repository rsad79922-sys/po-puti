import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';

const app=await isolatedServer(),db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));let browser;
// The live isolated server has its own WAL writer. Match its bounded busy timeout
// for this fixture connection rather than fail on a simultaneous short transaction.
db.exec('PRAGMA busy_timeout=5000');
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 for(const [username,provider] of [['alice_max','max'],['bob_max','max'],['tg_only','telegram'],['web_only',null]]){
  const res=await fetch(app.base+'/api/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'synthetic-password'})});
  assert.equal(res.status,200);const body=await res.json();
  if(provider)db.prepare('INSERT INTO mini_accounts VALUES(?,?,?)').run(provider,username+'_external',body.user.id);
 }
 await page.goto(app.base+'/#/profile');
 await page.locator('[data-action="account-tab"][data-tab="register"]').click();
 await page.locator('#reg-username').fill('browser_max_admin');await page.locator('#reg-password').fill('synthetic-password');await page.locator('[name="terms"]').check();await page.locator('#login-form [type="submit"]').click();await page.locator('#search-form').waitFor();await page.goto(app.base+'/#/profile');await page.locator('#profile-form').waitFor();
 assert.equal(await page.locator('[data-v3-action="admin-section"][data-section="max"]').count(),0);
 db.prepare("UPDATE users SET role='admin' WHERE username='browser_max_admin'").run();
 await page.goto(app.base+'/admin');await page.getByRole('heading',{name:'Кабинет администратора',exact:true}).waitFor();
 await page.locator('[data-v3-action="admin-section"][data-section="max"]').click();
 await page.locator('[data-max-admin]').waitFor();assert.equal(await page.locator('[data-max-admin] .stat strong').first().textContent(),'2');
 assert.equal(await page.locator('[data-max-profile]').count(),2);
 const labels=await page.locator('[data-max-profile] h3').allTextContents();assert(labels.some(x=>x==='alice_max'));assert(labels.some(x=>x==='bob_max'));
 assert.equal(await page.locator('[data-max-profile]').getByText('Участник бонусной программы MAX').count(),2);
 await page.locator('[data-v3-action="admin-refresh-max"]').click();await page.locator('[data-max-admin]').waitFor();
 assert.equal(await page.locator('[data-max-profile]').count(),2);
 await page.locator('[data-max-profile] [data-v3-action="admin-user-detail"]').first().click();await page.locator('#dialog-title').filter({hasText:'Профиль и история'}).waitFor();
 await page.locator('[data-action="modal-close"]').first().click();
 await page.locator('[data-v3-action="admin-section"][data-section="bots"]').click();await page.locator('[data-bot-form="campaign"]').waitFor();assert.equal(await page.locator('[data-max-admin]').count(),0);
 assert.deepEqual(errors,[]);console.log('PASS: mobile admin MAX tab, exact profile count, verified status, refresh, account detail, legacy bots UI');
}finally{if(browser)await browser.close();db.close();await app.stop()}
