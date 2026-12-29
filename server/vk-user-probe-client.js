'use strict';
(async()=>{
 const button=document.getElementById('verify'),result=document.getElementById('result');
 let query=location.search.slice(1);
 history.replaceState(null,'',location.pathname);
 const deadline=(promise,ms=6000)=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('timeout')),ms);
  Promise.resolve(promise).then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)});
 });
 try{
  if(!window.vkBridge?.send)throw Error('bridge unavailable');
  await deadline(window.vkBridge.send('VKWebAppInit'));
  if(!new URLSearchParams(query).has('sign')){
   const launch=await deadline(window.vkBridge.send('VKWebAppGetLaunchParams'));
   if(!launch||typeof launch!=='object')throw Error('launch unavailable');
   const fields=new URLSearchParams();
   for(const [key,value]of Object.entries(launch))if((key==='sign'||key.startsWith('vk_'))&&['string','number'].includes(typeof value))fields.append(key,String(value));
   query=fields.toString();
  }
  if(!new URLSearchParams(query).has('sign'))throw Error('no signature');
  result.textContent='Готово к проверке.';button.disabled=false;
  button.addEventListener('click',async()=>{
   button.disabled=true;
   try{
    const response=await deadline(fetch('/vk-miniapp/user-probe',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData:query}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'}));
    if(!response.ok||!(await response.json()).ok)throw Error('rejected');
    result.textContent='ВКонтакте подтвердил подписанный запуск. Аккаунт не создан.';
   }catch{result.textContent='Запуск не подтверждён. Закройте мини-приложение и откройте снова.'}
   finally{query=''}
  },{once:true});
  // The operator requested a read-only launch diagnostic without further manual steps.
  // This checks the signed launch only; no consent, session, or user record is created.
  button.click();
 }catch{query='';result.textContent='Подписанные параметры не получены. Откройте мини-приложение непосредственно из ВКонтакте.'}
})();
