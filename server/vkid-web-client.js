'use strict';
document.addEventListener('submit',async event=>{
 const form=event.target;if(!form.dataset.action)return;event.preventDefault();
 const status=document.getElementById('status'),button=form.querySelector('button');
 if(button.disabled)return;button.disabled=true;
 try{
  const values=new FormData(form),main=document.querySelector('main');
  if(form.dataset.action==='probe'){
   const response=await fetch('/vkid-web/probe/start',{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',
    headers:{'content-type':'application/json','x-po-puti-session':'cookie'},body:JSON.stringify({confirmed:values.get('confirm')==='on'})});
   const result=await response.json();if(!response.ok)throw Error(result.error||'Проверка не началась');
   const target=new URL(result.authorizationUrl);
   if(target.origin!=='https://id.vk.com'||target.pathname!=='/authorize')throw Error('Неверный адрес VK ID');
   location.assign(target.href);return;
  }
  const response=await fetch('/vkid-web/finish',{method:'POST',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',
   headers:{'content-type':'application/json','x-po-puti-session':'cookie'},
   body:JSON.stringify({action:form.dataset.action,consent:values.get('consent')==='on',termsAccepted:values.get('terms')==='on',termsVersion:main.dataset.policy,disclosureVersion:main.dataset.disclosure,login:values.get('login'),password:values.get('password'),linkCode:values.get('linkCode')})});
  const result=await response.json();if(!response.ok||result.user?.role!=='user')throw Error(result.error||'Вход не выполнен');
  form.reset();
  // Ordinary PWA nonsecret cookie-session marker, not a token.
  try{localStorage.removeItem('po-puti-access-v2');localStorage.setItem('po-puti-cookie-session-v1','cookie:'+crypto.randomUUID())}catch{}
  location.replace('/#/search');
 }catch(error){status.textContent=error.message;}finally{button.disabled=false;}
});
