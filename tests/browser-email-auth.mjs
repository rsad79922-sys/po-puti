import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import {isolatedServer} from './helpers/server.mjs';
import {mailSink} from './helpers/smtp.mjs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';

const sink=await mailSink(),app=await isolatedServer(sink.env);
let browser;
try{
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const context=await browser.newContext(), page=await context.newPage(), errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const form=page.locator('#email-auth-form'), user='browser@example.test', password='mail-browser-test', next='updated-browser-pass';
 const fill=async (name,value)=>form.locator('[name="'+name+'"]').fill(value);
 const mailSubmit=async()=>form.locator('[type="submit"]').click();
 const login=async (identifier,pass)=>{
  await page.locator('#reg-username').fill(identifier);
  await page.locator('#reg-password').fill(pass);
  await page.locator('#login-form [type="submit"]').click();
  await page.locator('#search-form').waitFor();
 };
 const logout=async()=>{
  await page.goto(app.base+'/#/profile');
  await page.locator('#profile-form').waitFor();
  await page.locator('[data-action="logout"]').click();
  await page.locator('[data-action="logout-confirm"]').click();
  await page.locator('#login-form').waitFor();
 };
 await page.goto(app.base);
 await page.getByText('Забыли пароль?',{exact:true}).waitFor();
 await page.locator('[data-action="account-tab"][data-tab="register"]').click();
 await fill('email',user);await fill('name','Проверка почты');await fill('phone','+7 900 000 00 01');
 await fill('password',password);await fill('confirmPassword',password);await form.locator('[name="terms"]').check();
 await mailSubmit();
 await fill('code',await sink.code(0));await mailSubmit();
 await page.locator('#login-form').waitFor();
 await login(user,password);
 assert((await context.cookies()).some(c=>c.name==='poputi_session_v3'&&c.httpOnly));
 await logout();
 await page.getByText('Забыли пароль?',{exact:true}).click();
 await fill('email',user);await mailSubmit();await fill('code',await sink.code(1));
 await fill('password',next);await fill('confirmPassword',next);await mailSubmit();
 await page.locator('#login-form').waitFor();
 await login(user,next);
 await logout();
 const db=new DatabaseSync(join(app.dir,'po-puti.sqlite'));
 db.exec('PRAGMA busy_timeout=5000'); // The logout HTTP request may still hold its short write transaction.
 try{
  db.exec("DELETE FROM verified_emails; UPDATE users SET username='prior_browser_login' WHERE name='Проверка почты'");
 }finally{db.close()}
 await login('prior_browser_login',next);
 await page.goto(app.base+'/#/profile');
 await page.getByText('Привязать почту',{exact:true}).click();
 await fill('email','new-browser@example.test');await fill('password',next);await mailSubmit();
 await fill('code',await sink.code(2));await mailSubmit();
 await page.getByText(/new-browser@example\.test/).waitFor();
 await page.getByRole('link',{name:'Восстановить пароль'}).click();
 await page.getByRole('heading',{name:'Восстановление пароля'}).waitFor();
 await form.locator('[name="email"][readonly]').waitFor();
 assert.equal(await form.locator('[name="email"]').inputValue(),'new-browser@example.test');
 await mailSubmit();await fill('code',await sink.code(3));
 await fill('password',password);await fill('confirmPassword',password);await mailSubmit();
 await page.locator('#login-form').waitFor();await login('new-browser@example.test',password);
 assert.deepEqual(errors,[]);
 console.log('PASS: new signup, separate confirmation and sign-in, password recovery, and legacy binding through the browser');
}finally{if(browser)await browser.close();await app.stop();await sink.close()}
