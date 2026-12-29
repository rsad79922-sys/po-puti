'use strict';
(async()=>{
 const status=document.getElementById('vk-status');
 let query=location.search.slice(1);
 // Avoid retaining a launch proof in navigations, referrals, storage or logs.
 history.replaceState(null,'',location.pathname+'#/login');
 const deadline=(promise,ms=6000)=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('timeout')),ms);
  Promise.resolve(promise).then(value=>{clearTimeout(timer);resolve(value)},error=>{clearTimeout(timer);reject(error)});
 });
 const load=src=>new Promise((resolve,reject)=>{
  const script=document.createElement('script');script.src=src;script.onload=resolve;script.onerror=reject;document.body.appendChild(script);
 });
 try{
  if(!window.vkBridge?.send)throw Error('bridge unavailable');
  await deadline(window.vkBridge.send('VKWebAppInit'));
  const params=new URLSearchParams(query);
  if(!params.has('sign')){
   const launch=await deadline(window.vkBridge.send('VKWebAppGetLaunchParams'));
   if(!launch||typeof launch!=='object')throw Error('launch unavailable');
   const fields=new URLSearchParams();
   for(const [key,value]of Object.entries(launch))if((key==='sign'||key.startsWith('vk_'))&&['string','number'].includes(typeof value))fields.append(key,String(value));
   query=fields.toString();
  }
  if(!new URLSearchParams(query).has('sign'))throw Error('signed launch unavailable');
  const response=await deadline(fetch('/vk-miniapp/api/public-config',{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'}));
  if(!response.ok)throw Error('config unavailable');
  const config=await response.json();if(typeof config?.privacy?.policyVersion!=='string')throw Error('policy unavailable');
  window.PO_PUTI_BACKEND=true;
  window.PO_PUTI_API_BASE='';
  window.PO_PUTI_VK_CONTEXT={initData:query,termsVersion:config.privacy.policyVersion,vkDisclosureVersion:document.getElementById('vk-boot').dataset.disclosureVersion};
  query='';
  await load('/vk-miniapp/user-features.js');
  await load('/vk-miniapp/user-app.js');
  if(!document.querySelector('#app .shell'))throw Error('app unavailable');
  document.getElementById('vk-boot').remove();
 }catch{
  query='';delete window.PO_PUTI_VK_CONTEXT;
  status.textContent='Не удалось подтвердить запуск ВКонтакте. Закройте мини-приложение и откройте его заново.';
 }
})();
