// The VK key stays only in this page's memory until its one HTTPS submission.
// Never persist it in browser storage, URLs, logs or visible UI.
(()=>{
 const config=JSON.parse(document.getElementById('miniapp-config').textContent);
 const button=document.getElementById('connect'),message=document.getElementById('message'),link=document.getElementById('publication'),expiry=document.getElementById('expiry');
 const retry=document.getElementById('retry');retry.onclick=()=>location.reload();
 const bridge=window.vkBridge;
 if(!bridge?.send){message.textContent='Не удалось загрузить подключение ВК. Обновите страницу.';button.disabled=true;return;}
 bridge.send('VKWebAppInit').catch(()=>{});
 let attempts=0;
 function render(state){
  if(!state.connected){button.hidden=false;return false;}
  button.hidden=true;retry.hidden=true;
  expiry.textContent=state.expiresAt?'ВК выдал доступ до '+new Date(state.expiresAt).toLocaleString('ru-RU')+'. После окончания срока потребуется новое подтверждение.':'ВК не сообщил срок доступа. Если разрешение перестанет действовать, потребуется новое подтверждение.';
  if(state.publication?.status==='published'&&state.publication?.url){
   try{const u=new URL(state.publication.url);if(u.protocol==='https:'&&u.hostname==='vk.com'&&/^\/wall-\d+_\d+$/.test(u.pathname)){link.href=u.href;link.hidden=false;}}catch{}
   message.textContent='Объявление опубликовано. Новые поездки будут появляться автоматически.';return true;
  }
  if(state.connected&&!state.publishingEnabled){message.textContent='ВК подключён. Публикации приостановлены в кабинете администратора.';return true;}
  if(state.lastError||state.publication?.status==='failed'||state.publication?.status==='uncertain'){message.textContent='Подключение сохранено. Публикация требует проверки в кабинете администратора.';return true;}
  return false;
 }
 async function poll(){
  try{const r=await fetch(config.status,{cache:'no-store',credentials:'omit'});if(r.ok&&render(await r.json()))return;}catch{}
  if(++attempts<90)setTimeout(poll,1000);else message.textContent='Подключение сохранено. Статус объявления доступен в кабинете администратора.';
 }
 button.addEventListener('click',async()=>{
  button.disabled=true;message.textContent='Подтвердите разрешение ВКонтакте…';
  let grant,submitted=false;
  try{
   grant=await bridge.send('VKWebAppGetAuthToken',{app_id:config.appId,scope:'wall'});
   const accessToken=grant?.access_token||grant?.local_access_token;
   if(typeof accessToken!=='string'||accessToken.length<20)throw Error();
   submitted=true;
   const response=await fetch(config.connect,{method:'POST',cache:'no-store',credentials:'omit',headers:{'content-type':'application/json'},body:JSON.stringify({nonce:config.nonce,accessToken,expires:grant.expires})});
   grant=null;
   const data=await response.json();
   if(!response.ok){message.textContent=data.error||'Подключение не завершено. Повторите попытку.';button.hidden=true;retry.hidden=false;return;}
   if(render(data))return;message.textContent='ВК подключён. Проверяем объявление…';poll();
  }catch{message.textContent=submitted?'Ответ сервера не получен. Проверьте подключение или повторите попытку.':'ВК не предоставил доступ. Откройте приложение внутри ВКонтакте аккаунтом администратора сообщества и повторите попытку.';button.disabled=false;if(submitted){button.hidden=true;retry.hidden=false;poll();}}
  finally{grant=null;}
 });
 // A reload resumes verification without asking for the same permission again.
 fetch(config.status,{cache:'no-store',credentials:'omit'}).then(r=>r.ok?r.json():null).then(state=>{if(state?.connected&&!render(state)){message.textContent='ВК подключён. Проверяем объявление…';poll();}}).catch(()=>{});
})();
