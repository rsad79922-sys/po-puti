// Diagnostic only. Do not retain token in browser storage, logs or URLs.
(()=>{
 const config=JSON.parse(document.getElementById('miniapp-config').textContent);
 const button=document.getElementById('connect'),message=document.getElementById('message'),retry=document.getElementById('retry'),expiry=document.getElementById('expiry');
 retry.onclick=()=>location.reload();
 const bridge=window.vkBridge;
 if(!bridge?.send){message.textContent='Откройте мини-приложение внутри ВКонтакте.';button.disabled=true;return;}
 bridge.send('VKWebAppInit').catch(()=>{});
 function render(state){
  if(!state?.candidateVerified)return false;
  message.textContent='Подтверждён пользовательский доступ и чтение записи со стены. Возможность редактирования ещё не проверена. Автоматические публикации не включены.';
  expiry.textContent=(state.expiresAt?'ВК сообщил срок действия до '+new Date(state.expiresAt).toLocaleString('ru-RU')+'. ':'ВК не сообщил срок действия. ')+(state.candidateValidUntil?'Диагностическая проверка сохранена до '+new Date(state.candidateValidUntil).toLocaleString('ru-RU')+'.':'');
  button.hidden=true;retry.hidden=false;return true;
 }
 button.addEventListener('click',async()=>{
  button.disabled=true;message.textContent='Подтвердите проверку разрешения ВКонтакте…';
  let grant;
  try{
   grant=await bridge.send('VKWebAppGetAuthToken',{app_id:config.appId,scope:'wall'});
   // Only the ordinary user API token; local_access_token is not a server credential.
   if(typeof grant?.access_token!=='string'||grant.access_token.length<20)throw Error();
   const response=await fetch(config.connect,{method:'POST',cache:'no-store',credentials:'omit',headers:{'content-type':'application/json'},body:JSON.stringify({nonce:config.nonce,accessToken:grant.access_token,expires:grant.expires})});
   grant=null;
   const data=await response.json();
   if(!response.ok){message.textContent=data.error||'Проверка прав не завершена.';button.hidden=true;retry.hidden=false;return;}
   if(!render(data))message.textContent='ВК не подтвердил серверный доступ. Публикации не включены.';
  }catch{message.textContent='ВК не подтвердил разрешение или ответ не получен. Публикации не включены.';retry.hidden=false;}
  finally{grant=null;button.disabled=false;}
 });
 fetch(config.status,{cache:'no-store',credentials:'omit'}).then(r=>r.ok?r.json():null).then(render).catch(()=>{});
})();
