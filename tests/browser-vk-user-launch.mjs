import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright';
import {DatabaseSync} from 'node:sqlite';
import sharp from 'sharp';
import {isolatedServer} from './helpers/server.mjs';
import {loopbackHttps} from './helpers/https.mjs';
const secret='synthetic-vk-user-browser-secret';
const tls=await loopbackHttps();
let app,browser,db;
function launch(id,overrides={}){
 const fields=new URLSearchParams({vk_user_id:String(id),vk_app_id:'54885524',
  vk_ts:String(Math.floor(Date.now()/1000)),vk_ref:randomUUID(),...overrides});
 fields.sort();fields.set('sign',createHmac('sha256',secret).update(fields.toString()).digest('base64url'));
 return fields.toString();
}
async function request(path,data,token){
 const r=await fetch(app.base+'/api/'+path,{method:data===undefined?'GET':'POST',
  headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
  body:data===undefined?undefined:JSON.stringify(data)});
 const body=await r.json();assert.equal(r.status,200,JSON.stringify(body));return body;
}
try{
 app=await isolatedServer({PUBLIC_ORIGIN:tls.base,VK_MINIAPP_ID:'54885524',VK_MINIAPP_ORIGIN:tls.base,
  VK_MINIAPP_USER_AUTH_ENABLED:'true',VK_MINIAPP_USER_SECRET:secret});
 tls.forwardTo(app.base);
 const legacy=await request('register',{username:'mini_existing_driver',password:'isolated-password',name:'Тестовый водитель'});
 const photo='data:image/png;base64,'+(await sharp({create:{width:8,height:8,channels:3,background:'#43caba'}}).png().toBuffer()).toString('base64');
 await request('profile',{name:'Тестовый водитель',photo},legacy.token);
 const date=new Date(Date.now()+4*86400000).toISOString().slice(0,10);
 const ride=await request('rides',{from:'Москва',to:'Санкт-Петербург',date,time:'15:30',seats:3,price:600,car:'Тестовый автомобиль'},legacy.token);
 // Test-only exception: permit our synthetic public VK host to frame a loopback TLS fixture.
 // No real network calls or production browser settings are affected.
 const engine=process.env.BROWSER_ENGINE||'chromium';
 browser=await(engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{args:['--no-sandbox','--disable-features=LocalNetworkAccessChecks'],...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})}:{})});
 const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'}),page=await context.newPage(),errors=[],logs=[],requests=[];
 page.on('pageerror',err=>errors.push(err.message));page.on('console',m=>logs.push(m.text()));
 page.on('request',req=>{if(req.url().startsWith(tls.base+'/'))requests.push({path:new URL(req.url()).pathname,headers:req.headers()})});
 let payload=launch(99),bridgeFallback=false;
 const fakeHost='https://vk.ru/vk-user-fixture';
 await page.route(fakeHost,route=>route.fulfill({contentType:'text/html',body:`<iframe title="VK Mini App" src="${tls.base}/vk-miniapp/?${bridgeFallback?'':payload.replaceAll('&','&amp;')}" width="500" height="800"></iframe>`}));
 await page.route('**/vk-miniapp/bridge.js',route=>route.fulfill({contentType:'text/javascript',body:'window.vkBridge={send:async(m)=>{if(m==="VKWebAppInit")return {};if(m==="VKWebAppGetLaunchParams")return '+JSON.stringify(Object.fromEntries(new URLSearchParams(payload)))+';throw Error("unexpected bridge operation")}};'}));
 await page.route(new RegExp('^https://(?!127\\.0\\.0\\.1:|vk\\.ru/vk-user-fixture)'),route=>route.abort());
 // Model the production reverse proxy: only /vk-miniapp/ reaches the Po Puti service.
 await page.route(tls.base+'/**',route=>{
  const path=new URL(route.request().url()).pathname;
  return path.startsWith('/vk-miniapp/')?route.fallback():route.fulfill({status:404,body:'different service'});
 });
 await page.goto(fakeHost);
 const frame=page.frameLocator('iframe'),create=frame.getByRole('button',{name:'Создать профиль через ВКонтакте'});
 try{await create.waitFor({timeout:8000})}catch(e){console.error('FRAME',await page.locator('body').innerText(),await frame.locator('body').innerText().catch(()=>''),errors,logs,requests.map(r=>r.path));throw e}
 const terms=frame.locator('#mini-create input[name=terms]');
 assert.equal(await terms.isChecked(),false);
 db=new DatabaseSync(app.dir+'/po-puti.sqlite');
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='vk'").get().n,0);
 await create.click();
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='vk'").get().n,0);
 await terms.check();await create.click();
 await frame.locator('#search-form').waitFor({timeout:15000});
 const current=db.prepare("SELECT user_id FROM mini_accounts WHERE provider='vk' AND external='99'").get().user_id;
 await frame.locator('#search-from').fill('Москва');await frame.locator('#search-to').fill('Санкт-Петербург');await frame.locator('#search-date').fill(date);
 await frame.locator('#search-form button[type=submit]').click();
 await frame.getByRole('button',{name:'Поездка Москва — Санкт-Петербург'}).click({timeout:15000});
 await frame.getByRole('button',{name:'Отправить заявку'}).click();
 const popup=frame.locator('[data-action=apply-confirm]');
 await popup.click();
 await frame.getByText('Ваша заявка',{exact:true}).waitFor();
 assert.equal(db.prepare('SELECT count(*) n FROM requests WHERE ride_id=? AND user_id=?').get(ride.id,current).n,1);
 const inner=page.frames().find(f=>f.url().startsWith(tls.base+'/vk-miniapp/'));
 assert(inner);assert(!inner.url().includes('sign='));
 assert.equal(await inner.evaluate(()=>localStorage.length+sessionStorage.length),0);
 assert(requests.some(r=>r.path==='/vk-miniapp/api/state'&&r.headers.authorization));
 assert(requests.every(r=>!r.headers['x-po-puti-session']&&!r.headers.cookie));
 assert(requests.every(r=>r.path.startsWith('/vk-miniapp/')),'No same-origin request may escape VK proxy namespace');
 assert(requests.some(r=>r.path==='/vk-miniapp/styles.css'),'VK CSS must use proxy namespace');
 assert(requests.some(r=>/^\/vk-miniapp\/uploads\//.test(r.path)),'VK profile image must use proxy namespace');
 assert(requests.every(r=>!r.path.startsWith('/vk-miniapp/api/bonus')),'VK must not invoke MAX bonus UI');
 // Reopen with whichever launch parameter source VK host supplies; same profile.
 payload=launch(99);bridgeFallback=true;await page.reload();
 await frame.locator('#search-form').waitFor({timeout:15000});
 assert.equal(db.prepare("SELECT count(*) n FROM mini_accounts WHERE provider='vk'").get().n,1);
 // Explicit linking via credentials, with no cookie and no creation.
 payload=launch(100);bridgeFallback=false;await page.reload();
 await frame.getByRole('button',{name:'Создать профиль через ВКонтакте'}).waitFor();
 await frame.getByText('Уже есть профиль? Привязать его').click();
 await frame.locator('#mini-link [name=login]').fill('mini_existing_driver');
 await frame.locator('#mini-link [name=password]').fill('isolated-password');
 assert.equal(await frame.locator('#mini-link [name=linkConfirmed]').isChecked(),false);
 await frame.locator('#mini-link [name=linkConfirmed]').check();
 await frame.getByRole('button',{name:'Войти и привязать ВКонтакте'}).click();
 await frame.locator('#search-form').waitFor({timeout:15000});
 assert.equal(db.prepare("SELECT user_id FROM mini_accounts WHERE provider='vk' AND external='100'").get().user_id,legacy.user.id);
 assert(requests.every(r=>r.path.startsWith('/vk-miniapp/')));assert(!JSON.stringify(logs).includes(secret));assert.deepEqual(errors,[]);
 console.log('PASS: VK-hosted iframe shared app browser, consent before creation, bearer search/booking, repeat login and explicit existing-account link; no cookies/storage');
}finally{db?.close();if(browser)await browser.close();if(app)await app.stop();await tls.stop();}
