import assert from 'node:assert/strict';import http from 'node:http';import {once} from 'node:events';import {DatabaseSync} from 'node:sqlite';import {randomUUID} from 'node:crypto';import {chromium,webkit} from 'playwright';import {isolatedServer} from './helpers/server.mjs';
let broken=false;const geocoded=[];const router=http.createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url.startsWith('/geocode')){
 const q=new URL(req.url,'http://fixture').searchParams.get('q');geocoded.push(q);
 res.end(JSON.stringify(q==='Нефтекамск, Ленина 10'?[
  {display_name:'Нефтекамск, улица Ленина, 10',name:'10',addresstype:'house',lon:'54.246',lat:'56.091'},
  {display_name:'Нефтекамск, улица Ленина, 10А',name:'10А',addresstype:'house',lon:'54.249',lat:'56.092'}
 ]:[]));return;
 }res.end(JSON.stringify(broken?{code:'NoRoute'}:{code:'Ok',routes:[{distance:1789500,duration:6000}]}))});router.listen(0,'127.0.0.1');await once(router,'listening');const app=await isolatedServer({ROUTING_PROVIDER:'osrm',ROUTING_URL:'http://127.0.0.1:'+router.address().port,APP_ORIGINS:'https://localhost',GEOCODING_URL:'http://127.0.0.1:'+router.address().port+'/geocode'});let browser,db;
const engine=process.env.BROWSER_ENGINE||'chromium';
try{
 browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'?{...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']}:{})});const errors=[];
 for(const native of [false,true]){
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'America/Los_Angeles'});if(native)await context.addInitScript(base=>{window.PO_PUTI_API_BASE=base;window.Capacitor={getPlatform:()=> 'android',registerPlugin:()=>({addListener:async()=>({remove:async()=>{}}),removeAllDeliveredNotifications:async()=>{},unregister:async()=>{}})}},app.base);
  const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));let publication;page.on('request',req=>{if(req.url().endsWith('/api/rides')&&req.method()==='POST')publication=req.postDataJSON()});
  await page.goto(app.base);await page.locator('[data-action=account-tab][data-tab=register]').click();await page.locator('#reg-username').fill(native?'route_native':'route_pwa');await page.locator('#reg-password').fill('test-'+randomUUID());await page.locator('[name=terms]').check();await page.locator('#login-form [type=submit]').click();await page.locator('#search-form').waitFor();
  const testDate=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
  const geocodeStart=geocoded.length;
  await page.goto(app.base+'/#/publish');await page.locator('#pub-from').fill('Ижевск');await page.locator('#pub-to').fill('Нефтекамск');
  await page.locator('#pub-date').fill(testDate);await page.locator('#pub-time').fill('09:00');await page.locator('#pub-car').fill('Lada');await page.locator('#pub-price').fill('600');
  const summary=page.locator('#route-estimate');
  await summary.getByText('Ориентир от центра до центра.').waitFor();
  assert.match(await summary.innerText(),/км по дороге · примерно 1 ч 40 мин/);
  assert.equal(await page.locator('#route-point-choice').count(),0);
  assert.equal(geocoded.length,geocodeStart,'known cities need no address search');
  await page.locator('#pub-pickup').fill('Вокзал');
  await page.locator('#pub-dropoff').fill('Ленина 10');
  await summary.getByText('Ориентир от центра до центра.').waitFor();
  assert.equal(await page.locator('#route-point-choice').count(),0,'passenger instructions must not trigger address selection');
  assert.equal(geocoded.length,geocodeStart,'pickup and dropoff are not geocoded');
  assert.equal(await page.locator('#pub-date').inputValue(),testDate);
  assert.equal(await page.locator('#pub-price').inputValue(),'600');
  assert.equal(await page.locator('#pub-from').inputValue(),'Ижевск');
  assert.equal(await page.locator('#pub-dropoff').inputValue(),'Ленина 10');
  assert.equal(await page.evaluate(()=>db.draft.routePoints.at(-1).lon),54.247751);
  assert.equal(await page.locator('#pub-pickup').inputValue(),'Вокзал');
  await page.locator('#pub-pickup').fill('');
  await page.locator('#pub-dropoff').fill('');
  await page.goto(app.base+'/#/publish');await page.locator('#pub-from').fill('Москва');await page.locator('#pub-to').fill('Екатеринбург');const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10);await page.locator('#pub-date').fill(date);await page.locator('#pub-time').fill('23:00');await page.locator('#pub-car').fill('Lada');await page.locator('#pub-price').fill('500');
  await page.waitForFunction(()=>!!db.draft?.routeQuoteId);assert.equal(await page.locator('[name=estimatedDurationMinutes]').count(),0);assert.equal(await page.locator('[name=departureTimeZone]').count(),0);assert.equal(await page.locator('[name=routeWaypoints]').count(),0);
  await page.locator('#publish-form [type=submit]').click();await page.getByText(/км по дороге/).waitFor();await page.locator('[data-action=publish-confirm]').click();await page.waitForURL('**/#/ride/*');assert(publication.routeQuoteId);assert.equal(publication.departureTimeZone,'Europe/Moscow');assert.equal(publication.destinationTimeZone,'Asia/Yekaterinburg');await page.getByRole('heading',{name:'Поездка запланирована',exact:true}).waitFor();assert(!(await page.locator('body').innerText()).includes('Ожидает подтверждения'));
  const id=page.url().split('/').at(-1);if(!db)db=new DatabaseSync(app.dir+'/po-puti.sqlite');const stored=db.prepare('SELECT * FROM rides WHERE id=?').get(id);assert.equal(stored.estimated_duration_minutes,100);assert.equal(stored.eta_source,'osrm');
  // Re-edit uses the same automatic planner and keeps unrelated ride metadata immutable.
  await page.locator('[data-v4-action=edit-route]').click();await page.locator('#pub-time').fill('22:00');await page.waitForFunction(()=>!!db.draft?.routeQuoteId);assert(await page.locator('#pub-car').isDisabled());await page.locator('#publish-form [type=submit]').click();await page.locator('[data-action=publish-confirm]').click();await page.waitForURL('**/#/ride/'+id);assert.equal(db.prepare('SELECT time FROM rides WHERE id=?').get(id).time,'22:00');assert.equal(db.prepare('SELECT COUNT(*) n FROM ride_eta_history WHERE ride_id=?').get(id).n,2);
  // An unrecognized passenger meeting note must not prevent an explicitly approximate city-centre route.
  await page.goto(app.base+'/#/publish');await page.locator('#pub-from').fill('Москва');await page.locator('#pub-to').fill('Тверь');await page.locator('#pub-date').fill(date);await page.locator('#pub-time').fill('12:00');await page.locator('#pub-car').fill('Lada');await page.locator('#pub-price').fill('200');await page.locator('#pub-pickup').fill('Переулок без геокодера 123');await page.locator('#route-estimate').getByText('Ориентир от центра до центра.').waitFor();assert.equal(await page.locator('#route-point-choice').count(),0);assert.equal(await page.locator('[name=estimatedDurationMinutes]').count(),0);await page.locator('#pub-dropoff').fill('Автовокзал');await page.locator('#pub-to').fill('Уфа');await page.locator('#route-estimate').getByText('Ориентир от центра до центра.').waitFor();assert.equal(await page.locator('#route-point-choice').count(),0);await page.locator('#publish-form [type=submit]').click();await page.getByText(/Автовокзал/).waitFor();await page.locator('[data-action=publish-confirm]').click();await page.waitForURL('**/#/ride/*');assert.equal(publication.pickup,'Переулок без геокодера 123');assert.equal(publication.dropoff,'Автовокзал');assert.equal(publication.routePoints.at(-1).lon,55.9721);const noteRide=db.prepare('SELECT * FROM rides WHERE id=?').get(page.url().split('/').at(-1));assert.equal(noteRide.dropoff,'Автовокзал');assert.equal(noteRide.pickup,'Переулок без геокодера 123');
  await context.close();
 }
 assert.deepEqual(errors,[]);console.log('PASS ('+engine+'): PWA and Android bridge auto-road planning, no technical route controls, server IANA timing despite device timezone, exact statuses, route edit/history and city-center routing with preserved meeting notes');
}finally{db?.close();await browser?.close();await app.stop();router.close();await once(router,'close')}
