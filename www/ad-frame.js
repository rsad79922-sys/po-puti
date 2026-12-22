/* This file is served on the dedicated ad origin. It receives no user/session
 * identifier, launch payload, route, email or credentials from the parent. */
(()=>{
 if(parent===window)return;
 const q=new URLSearchParams(location.search),request=q.get('request'),parentOrigin=q.get('parent');
 let origin;try{origin=new URL(parentOrigin);if(origin.protocol!=='https:'||origin.origin!==parentOrigin||parentOrigin===location.origin||!request||!/^[-a-f0-9]{36}$/.test(request))return}catch{return}
 const report=(state,height=160)=>parent.postMessage({type:'poputi-ad-state',request,state,height},parentOrigin);
 const container=document.getElementById('ad');let finished=false;
 const empty=()=>{if(!finished){finished=true;report('empty')}};
 const loaded=()=>{if(!finished){finished=true;report('loaded',Math.min(320,document.documentElement.scrollHeight))}};
 setTimeout(empty,8000);
 const script=document.createElement('script');script.async=true;script.referrerPolicy='no-referrer';script.onerror=empty;
 if(q.get('provider')==='yandex'){
  const id=q.get('blockId');if(!id||!/^[A-Za-z0-9_-]{1,100}$/.test(id))return empty();
  window.yaContextCb=[()=>{try{window.Ya.Context.AdvManager.render({blockId:id,renderTo:'ad',onRender:loaded,onError:empty,onNoAds:empty})}catch{empty()}}];script.src='https://yandex.ru/ads/system/context.js';
 }else if(q.get('provider')==='vk'){
  const client=q.get('clientId'),slot=q.get('slotId');if(!/^ad-\d{1,20}$/.test(client||'')||!/^\d{1,9}$/.test(slot||''))return empty();
  const tag=document.createElement('ins');tag.className='mrg-tag';tag.style.cssText='display:inline-block;width:300px;height:250px';tag.dataset.adClient=client;tag.dataset.adSlot=slot;container.appendChild(tag);window.MRGtag=window.MRGtag||[];window.MRGtag.push({});script.src='https://ad.mail.ru/static/ads-async.js';
  const observer=new MutationObserver(()=>{if(container.querySelector('iframe,img,video')){observer.disconnect();loaded()}});observer.observe(container,{subtree:true,childList:true});
 }else return empty();
 document.head.appendChild(script);
})();
