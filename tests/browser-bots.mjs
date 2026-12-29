import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';
import {botHash} from '../server/bots.mjs';
const app=await isolatedServer({VK_GROUP_ID:'123456',VK_MEMBERSHIP_ENABLED:'0'}),db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));let browser;
try{
 const token=randomBytes(32).toString('base64url'),id=randomUUID();
 const at=Date.now();
 for(const [key,kind] of [['1','join'],['2','leave'],['3','join']])db.prepare('INSERT INTO vk_membership_events VALUES(?,?,?,?)').run('123456',key.repeat(64),kind,at);
 for(const [key,joined] of [['a',1],['b',0]])db.prepare('INSERT INTO vk_membership_members VALUES(?,?,?,?)').run('123456',key.repeat(64),joined,at);

 db.prepare('INSERT INTO bot_identities(id,platform,external_id,state_at,created) VALUES(?,?,?,?,?)').run(id,'telegram','12345',Date.now(),Date.now());
 db.prepare('INSERT INTO bot_links(token_hash,identity_id,expires) VALUES(?,?,?)').run(botHash(token),id,Date.now()+600000);
 const engine=process.env.BROWSER_ENGINE||'chromium';browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(app.base+'/#/bot-link/'+token);await page.locator('#login-form').waitFor();
 await page.locator('[data-action="account-tab"][data-tab="register"]').click();
 await page.locator('#reg-username').fill('browser_bot_link');await page.locator('#reg-password').fill('bot-browser-password');await page.locator('[name="terms"]').check();await page.locator('#login-form [type="submit"]').click();
 await page.locator('[data-bot-prepare]').waitFor();assert.equal(new URL(page.url()).hash,'#/bot-link/'+token);
 await page.locator('[data-bot-prepare]').click();await page.locator('#bot-link-code').waitFor();assert.match(await page.locator('#bot-link-code').textContent(),/^\d{6}$/);
 assert.equal(db.prepare('SELECT user_id FROM bot_identities WHERE id=?').get(id).user_id,null);
 const userId=db.prepare('SELECT id FROM users WHERE username=?').get('browser_bot_link').id;
 // Bot-side code entry is exercised by bots.mjs. Here complete its committed result to inspect the shared profile UI.
 db.prepare('UPDATE bot_identities SET user_id=? WHERE id=?').run(userId,id);
 await page.goto(app.base+'/#/profile');await page.locator('[data-bot-unlink]').waitFor();
 await page.locator('[data-bot-unlink]').click();await page.locator('[data-bot-unlink-confirm]').click();await page.waitForFunction(()=>!document.querySelector('[data-bot-unlink]'));
 assert.equal(db.prepare('SELECT user_id FROM bot_identities WHERE id=?').get(id).user_id,null);
 await page.locator('[data-bot-invite]').click();
 const dialog=page.getByRole('dialog');
 const invitation=dialog.locator('a[href*="/r/"]');
 await invitation.waitFor();
 assert.equal(await invitation.count(),1);
 const invitePath=new URL(await invitation.getAttribute('href'),app.base).pathname;
 assert.match(invitePath,/^\/r\/[A-Za-z0-9_-]{12}\/app$/);
 for (const channel of ['app','telegram','vk']) {
  const response=await fetch(app.base+invitePath.replace(/app$/,channel),{redirect:'manual'});
  assert.equal(response.status,302);
  assert.match(response.headers.get('location'),/#\/search$/);
  assert.match(response.headers.get('set-cookie'),/poputi_ref=/);
 }
 await page.locator('[data-action="modal-close"]').first().click();
 await page.goto(app.base+'/#/admin');await page.getByText('Доступ закрыт',{exact:true}).waitFor();
 assert.equal(await page.locator('[data-vk-membership]').count(),0);
 db.prepare("UPDATE users SET role='admin' WHERE id=?").run(userId);
 await page.goto(app.base+'/#/profile');
 await page.reload();await page.locator('#profile-form').waitFor();await page.goto(app.base+'/#/admin');
 await page.locator('[data-v3-action="admin-section"][data-section="bots"]').click();
 await page.locator('[data-bot-form="campaign"]').waitFor();
 const membershipCard=page.locator('[data-vk-membership]');await membershipCard.waitFor();
 assert.equal(await membershipCard.locator('[data-vk-membership-status]').textContent(),'выключен');
 for(const [key,value] of [['observed','2'],['joined','1'],['joinEvents','2'],['leaveEvents','1']])assert.equal(await membershipCard.locator('[data-vk-membership-count="'+key+'"]').textContent(),value);
 assert.match(await membershipCard.textContent(),/не общая численность участников/);
 await page.locator('[data-community-publications]').waitFor();assert.equal(await page.locator('[data-publication-channel]:disabled').count(),2);
 await page.locator('[data-bot-form="campaign"] [name="source"]').fill('<img src=x onerror=window.xss=1>');
 await page.locator('[data-bot-form="campaign"] [type="submit"]').click();
 const material=page.locator('section').filter({has:page.getByRole('heading',{name:'<img src=x onerror=window.xss=1>',exact:true})}).locator('[data-bot-material]');
 await material.waitFor();assert.equal(await page.evaluate(()=>window.xss),undefined);
 await material.click();await page.locator('#dialog-title').filter({hasText:'Материалы для ChatGPT'}).waitFor();await page.locator('[data-action="modal-close"]').first().click();
 await page.locator('[data-bot-form="broadcast/draft"] [name="text"]').fill('Информация с отдельным согласием');await page.locator('[data-bot-form="broadcast/draft"] [type="submit"]').click();
 await page.locator('[data-bot-confirm-broadcast]').waitFor();assert.equal(db.prepare('SELECT status FROM bot_broadcasts').get().status,'draft');
 await page.locator('[data-action="modal-close"]').first().click();await page.locator('[data-bot-history]').first().click();await page.getByText('История сообщений',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS: fragment link survives signup, explicit web confirmation, profile unlink and bot admin campaign/broadcast/history flows');
}finally{if(browser)await browser.close();db.close();await app.stop();}
