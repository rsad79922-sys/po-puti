/* Optional advertising controller. SDKs run only in a separate ad origin or
 * the native bridge; this document never executes a network's ad script. */
const advertisingState={owner:null,pending:null,key:'',items:[],validUntil:0,revision:0,epoch:0,frames:new Map(),events:new Map(),seen:new Set(),timers:new Set(),poll:null,vkShown:false};
const adEscape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function advertisingContext(){
 if(typeof nativePlatform==='function'&&nativePlatform())return 'android';
 if(typeof insideTelegramMiniApp!=='undefined'&&insideTelegramMiniApp)return 'telegram';
 if(typeof insideMax!=='undefined'&&insideMax||window.WebApp?.initData)return 'max';
 if(window.vkBridge?.isEmbedded?.()||new URLSearchParams(location.search).has('vk_app_id'))return 'vk';
 return 'web';
}
function advertisingConsentVersion(){return featureState.config?.ads.integration?.consentVersion||featureState.config?.privacy.policyVersion||'2026-11-v7'}
function advertisingEnabled(){return !!(featureState.config?.ads.integration?.enabled??featureState.config?.ads.enabled)}
function advertisingAllowed(){return typeof accessToken!=='undefined'&&!!accessToken&&location.hash==='#/search'&&me()?.role!=='admin'&&advertisingEnabled()&&featureState.consent===true}
function advertisingHideVk(){if(advertisingState.vkShown&&window.vkBridge){window.vkBridge.send('VKWebAppHideBannerAd').catch(()=>{});advertisingState.vkShown=false;document.documentElement.style.removeProperty('--vk-ad-height');document.documentElement.classList.remove('vk-banner-active')}}
function advertisingReset(){
 advertisingState.epoch++;
 for(const timer of advertisingState.timers)clearTimeout(timer);advertisingState.timers.clear();
 for(const state of advertisingState.frames.values()){state.observer?.disconnect();state.frame?.remove();}advertisingState.frames.clear();
 advertisingHideVk();advertisingState.key='';advertisingState.items=[];advertisingState.validUntil=0;advertisingState.pending=null;
 if(typeof preservedAdNodes!=='undefined')preservedAdNodes.clear();
 if(advertisingState.poll){clearInterval(advertisingState.poll);advertisingState.poll=null;}
 for(const node of document.querySelectorAll('[data-ad-slot]')){node.replaceChildren();node.hidden=true;}
}
async function advertisingEvent(ticket,type){
 if(!advertisingAllowed()||advertisingState.owner!==accessToken||!advertisingState.items.some(item=>item.ticket===ticket||item.fallback?.ticket===ticket))return;
 const send=(advertisingState.events.get(ticket)||Promise.resolve()).then(()=>api('/ads/events','POST',{ticket,type})).catch(()=>{});
 advertisingState.events.set(ticket,send);await send;if(advertisingState.events.get(ticket)===send)advertisingState.events.delete(ticket);
}
async function advertisingPoll(){
 if(!advertisingAllowed())return advertisingReset();const owner=accessToken;
 try{const state=await api('/ads/status');if(owner!==accessToken||!advertisingAllowed())return;
  if(!state.enabled){advertisingReset();return;}
  if(state.revision!==advertisingState.revision||Date.now()>=advertisingState.validUntil){advertisingReset();await advertisingSync();if(typeof syncNativeSearch==='function'&&nativeBridge())await syncNativeSearch();}
 }catch{}
}
async function advertisingSync(){
 if(!featureState.config?.ads.integration)return false;
 if(!advertisingAllowed()){advertisingReset();return true;}
 const owner=accessToken,key=owner+':'+advertisingContext()+':'+featureState.config.ads.integration.revision;
 if(advertisingState.owner!==owner){advertisingReset();advertisingState.seen.clear();advertisingState.owner=owner;}
 if(advertisingState.key===key&&Date.now()<advertisingState.validUntil){advertisingMount();return true;}
 if(advertisingState.pending)return advertisingState.pending;
 const epoch=advertisingState.epoch;let pending;pending=(async()=>{try{
  const state=await api('/ads/placements?context='+advertisingContext());
  if(epoch!==advertisingState.epoch||owner!==accessToken||!advertisingAllowed())return;
  advertisingState.key=key;advertisingState.revision=state.revision;advertisingState.items=state.items||[];advertisingState.validUntil=state.validUntil||Date.now()+30000;
  if(!advertisingState.poll)advertisingState.poll=setInterval(advertisingPoll,30000);
  advertisingMount();
 }catch{}finally{if(advertisingState.pending===pending)advertisingState.pending=null;}})();
 advertisingState.pending=pending;return pending;
}
function advertisingNativeConfig(){
 const ads=featureState.config?.ads||{enabled:false};if(!ads.integration)return ads;
 return {...ads,integration:{...ads.integration,descriptors:advertisingState.owner===accessToken?advertisingState.items:[],validUntil:advertisingState.validUntil}};
}
function advertisingOwn(slot,item){
 const label='Реклама · '+item.advertiser+(item.erid?' · erid: '+item.erid:'');
 slot.innerHTML=`<article class="own-ad"><span class="ad-label">${adEscape(label)}</span><a href="${adEscape(item.targetUrl)}" target="_blank" rel="sponsored noopener noreferrer" referrerpolicy="no-referrer">${item.imageUrl?`<img src="${adEscape((typeof SERVER_BASE==='string'?SERVER_BASE:'')+item.imageUrl)}" alt="" loading="lazy">`:''}<strong>${adEscape(item.title)}</strong>${item.body?`<p>${adEscape(item.body)}</p>`:''}<span class="own-ad-cta">Подробнее →</span></a></article>`;slot.hidden=false;
 const state={observer:null};advertisingState.frames.set(item.placement,state);
 slot.querySelector('a').addEventListener('click',async()=>{if(!advertisingState.seen.has(item.ticket)){advertisingState.seen.add(item.ticket);await advertisingEvent(item.ticket,'impression')}advertisingEvent(item.ticket,'click')});
 const record=()=>{if(!document.contains(slot)||document.visibilityState!=='visible'||!advertisingAllowed())return;const r=slot.getBoundingClientRect();if(r.bottom<=0||r.top>=innerHeight)return;if(!advertisingState.seen.has(item.ticket)){advertisingState.seen.add(item.ticket);advertisingEvent(item.ticket,'impression');}};
 const observe=entries=>{for(const entry of entries){if(entry.intersectionRatio>=.5){const timer=setTimeout(()=>{advertisingState.timers.delete(timer);record()},1000);advertisingState.timers.add(timer);state.timer=timer;}else if(state.timer){clearTimeout(state.timer);advertisingState.timers.delete(state.timer);state.timer=null;}}};
 if(window.IntersectionObserver){state.observer=new IntersectionObserver(observe,{threshold:[.5]});state.observer.observe(slot);}else{const timer=setTimeout(record,1000);advertisingState.timers.add(timer);}
}
function advertisingFallback(slot,item){
 const state=advertisingState.frames.get(item.placement);state?.observer?.disconnect();state?.frame?.remove();advertisingState.frames.delete(item.placement);
 slot.replaceChildren();slot.hidden=true;
 if(advertisingAllowed()&&item.fallback)advertisingOwn(slot,item.fallback);
}
async function advertisingVk(slot,item){
 const owner=accessToken;slot.hidden=true;
 try{
  if(!window.vkBridge)await new Promise((resolve,reject)=>{let script=document.querySelector('[data-vk-ad-bridge]');if(script){script.addEventListener('load',resolve,{once:true});script.addEventListener('error',reject,{once:true});return;}script=document.createElement('script');script.dataset.vkAdBridge='true';script.src='/vendor/vk-bridge.js';script.onload=resolve;script.onerror=reject;document.head.appendChild(script);});
  if(owner!==accessToken||!advertisingAllowed())return;
  if(!window.vkBridge?.supports?.('VKWebAppShowBannerAd'))throw Error();
  await window.vkBridge.send('VKWebAppInit');
  const result=await window.vkBridge.send('VKWebAppShowBannerAd',{banner_location:'bottom',layout_type:'resize',can_close:true});
  if(!result.result)throw Error();advertisingState.vkShown=true;
  if(owner!==accessToken||!advertisingAllowed()){advertisingHideVk();return;}
  document.documentElement.style.setProperty('--vk-ad-height',Math.min(160,Math.max(0,result.banner_height||0))+'px');
  document.documentElement.classList.add('vk-banner-active');
 }catch{advertisingFallback(slot,item)}
}
function advertisingFrame(slot,item){
 let origin;try{origin=new URL(item.frameOrigin);if(origin.protocol!=='https:'||origin.origin!==item.frameOrigin||origin.origin===location.origin)throw Error()}catch{return advertisingFallback(slot,item)}
 const request=crypto.randomUUID(),url=new URL('/ad-frame.html',origin);
 for(const [key,value]of Object.entries({parent:location.origin,request,provider:item.provider,blockId:item.blockId||'',clientId:item.clientId||'',slotId:item.slotId||''}))url.searchParams.set(key,value);
 const frame=document.createElement('iframe');frame.src=url.href;frame.title='Реклама';frame.referrerPolicy='no-referrer';frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');frame.className='network-ad-frame';frame.loading='lazy';
 slot.replaceChildren(frame);slot.hidden=false;const state={frame,request,origin:origin.origin,loaded:false};advertisingState.frames.set(item.placement,state);
 const timeout=setTimeout(()=>{advertisingState.timers.delete(timeout);if(advertisingState.frames.get(item.placement)===state&&!state.loaded)advertisingFallback(slot,item)},10000);advertisingState.timers.add(timeout);
}
function advertisingMount(){
 if(!advertisingAllowed())return advertisingReset();if(advertisingContext()==='android'&&nativeBridge())return;
 for(const item of advertisingState.items){const slot=document.querySelector('[data-ad-slot="'+item.placement+'"]');if(!slot||advertisingState.frames.has(item.placement))continue;
  if(item.provider==='direct')advertisingOwn(slot,item);
  else if(item.transport==='vk_bridge'){advertisingState.frames.set(item.placement,{pending:true});advertisingVk(slot,item);}
  else if(item.transport==='frame')advertisingFrame(slot,item);
 }
}
function advertisingOwnsSlot(name){return advertisingState.frames.has(name)}
window.addEventListener('message',event=>{
 for(const [placement,state]of advertisingState.frames){if(!state.frame||event.source!==state.frame.contentWindow||event.origin!==state.origin||event.data?.type!=='poputi-ad-state'||event.data.request!==state.request)continue;
  const slot=document.querySelector('[data-ad-slot="'+placement+'"]'),item=advertisingState.items.find(x=>x.placement===placement);if(!slot||!item||!advertisingAllowed())return;
  if(event.data.state==='loaded'){state.loaded=true;state.frame.style.height=Math.min(320,Math.max(50,Number(event.data.height)||160))+'px';}
  else if(event.data.state==='empty')advertisingFallback(slot,item);
 }
});
window.addEventListener('hashchange',()=>{if(location.hash!=='#/search')advertisingReset()});
window.addEventListener('pagehide',advertisingReset);
window.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&typeof featureState!=='undefined')advertisingPoll()});
window.dispatchEvent(new Event('advertising-ready'));

const advertisingAdminState={edit:null};
const advertisingContextLabels={web:'Сайт / PWA',android:'Android',telegram:'Telegram Mini App',max:'MAX Mini App',vk:'VK Mini App'};
const advertisingPlacementLabels={search:'Под поиском',results:'В результатах'};
const advertisingProviders={none:'Выключено',direct:'Своя реклама',yandex:'Яндекс',vk:'VK'};
function advertisingAdminMarkup(data){
 if(!data)return '';
 const s=data.settings,edit=data.campaigns.find(c=>c.id===advertisingAdminState.edit)||{name:'',title:'',body:'',targetUrl:'',advertiser:'',erid:'',imageUrl:'',active:false,labelConfirmed:false,weight:1,dailyCap:3,startsAt:null,endsAt:null,contexts:Object.keys(advertisingContextLabels),placements:['search','results']};
 const check=(name,label,value)=>`<label class="checkbox-line"><input type="checkbox" name="${name}" ${value?'checked':''}>${label}</label>`;
 const field=(name,label,value='',attrs='')=>`<label class="field">${label}<input name="${name}" value="${adEscape(value)}" ${attrs}></label>`;
 const date=value=>value?new Date(value-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,16):'';
 const rules=s.rules.map(r=>`<fieldset class="ad-admin-rule" data-ad-rule="${r.context}:${r.placement}"><legend>${advertisingContextLabels[r.context]} · ${advertisingPlacementLabels[r.placement]}</legend><label class="field">Источник<select name="provider">${Object.entries(advertisingProviders).map(([v,label])=>`<option value="${v}" ${r.provider===v?'selected':''}>${label}</option>`).join('')}</select></label>${field('blockId','ID блока Яндекса',r.blockId,'maxlength="100"')}${field('clientId','VK web client ID (ad-…)',r.clientId,'maxlength="100"')}${field('slotId','VK slot ID (для сайта / Android)',r.slotId,'inputmode="numeric" maxlength="9"')}${check('platformApproved','Подтверждены условия показа этой сети на данной платформе',r.platformApproved)}${check('fallback','При отсутствии сетевого объявления показать свою рекламу',r.fallback)}</fieldset>`).join('');
 const metrics=data.metrics.map(m=>`<tr><td>${adEscape(m.day)}</td><td>${adEscape(data.campaigns.find(c=>c.id===m.campaign_id)?.name||m.campaign_id)}</td><td>${advertisingContextLabels[m.context]}</td><td>${m.impressions}</td><td>${m.clicks}</td></tr>`).join('');
 return `<section class="section-card"><h2>Размещения рекламы</h2><p class="subtle">Два места: под поиском и в результатах. Каждый источник включается отдельно для сайта, Android и мини-приложений. Реклама не появляется в формах входа, чате и кабинете администратора.</p>${!data.operatorConfigured?'<p class="warning">Для включения заполните оператора и контакт политики конфиденциальности.</p>':''}${data.forcedOff?'<p class="warning">На сервере включена аварийная остановка рекламы.</p>':''}<form id="ads-settings-form" class="ad-admin-grid">${check('enabled','Включить рекламные размещения',s.enabled)}${check('test','Тестовый режим сетей: Яндекс и VK не запрашиваются',s.test)}${check('policyApproved','Политика конфиденциальности проверена и утверждена для этих размещений',s.policyApproved)}${check('termsYandex','Приняты условия Яндекса для подключённых площадок',s.terms.yandex)}${check('termsVk','Приняты условия VK для подключённых площадок',s.terms.vk)}${field('frameOrigin','Отдельный HTTPS-домен сетевой веб-рекламы',s.frameOrigin,'type="url" placeholder="https://ads.example.ru"')}<p class="subtle">Домен размещений изолирует SDK от аккаунтов и переписки. Своя реклама работает без внешних SDK. Для VK Mini App доступен один платформенный баннер — выберите место «Под поиском».</p>${rules}${field('reason','Основание изменения','','required maxlength="1000"')}<button class="btn btn-primary" type="submit">Сохранить размещения</button></form></section>
 <section class="section-card"><div class="between"><h2>Свои кампании</h2><button class="btn btn-ghost" data-ad-new>Новая кампания</button></div><div class="stack">${data.campaigns.map(c=>`<div class="ad-admin-rule"><strong>${adEscape(c.name)}</strong><p>${c.active?'Включена':'Остановлена / черновик'} · ${c.contexts.map(k=>advertisingContextLabels[k]).join(', ')}</p><button class="btn btn-outline" data-ad-edit="${c.id}">Изменить</button>${c.active?` <button class="btn btn-danger" data-ad-stop="${c.id}">Остановить</button>`:''}</div>`).join('')||'<p class="subtle">Кампаний пока нет.</p>'}</div><h3 style="margin-top:24px">${edit.id?'Изменить кампанию':'Создать кампанию'}</h3><form id="ads-campaign-form" class="ad-admin-grid">${field('name','Внутреннее название',edit.name,'required maxlength="80"')}${field('title','Заголовок',edit.title,'required maxlength="100"')}<label class="field">Описание<textarea name="body" maxlength="400">${adEscape(edit.body)}</textarea></label>${field('targetUrl','Куда ведёт объявление',edit.targetUrl,'required type="url" maxlength="2048"')}${field('advertiser','Рекламодатель',edit.advertiser,'maxlength="150"')}${field('erid','erid, если требуется для объявления',edit.erid,'maxlength="100"')}<label class="field">Изображение<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"></label>${check('removeImage','Убрать прежнее изображение',false)}<div class="two-col">${field('startsAt','Начало (ваше местное время)',date(edit.startsAt),'type="datetime-local"')}${field('endsAt','Окончание (ваше местное время)',date(edit.endsAt),'type="datetime-local"')}</div><div class="two-col">${field('weight','Вес ротации',edit.weight,'type="number" min="1" max="100" required')}${field('dailyCap','Максимум показов человеку за 24 часа',edit.dailyCap,'type="number" min="1" max="100" required')}</div><fieldset><legend>Платформы</legend>${Object.entries(advertisingContextLabels).map(([v,label])=>check('context:'+v,label,edit.contexts.includes(v))).join('')}</fieldset><fieldset><legend>Места</legend>${Object.entries(advertisingPlacementLabels).map(([v,label])=>check('placement:'+v,label,edit.placements.includes(v))).join('')}</fieldset>${check('labelConfirmed','Проверены маркировка «Реклама», рекламодатель, erid и условия площадок',edit.labelConfirmed)}${check('active','Кампания включена',edit.active)}${field('reason','Основание изменения','','required maxlength="1000"')}<div class="actions"><button class="btn btn-outline" data-ad-preview type="button">Предпросмотр без показа и статистики</button><button class="btn btn-primary" type="submit">Сохранить кампанию</button></div><div id="ads-preview" class="ad-preview" hidden></div></form></section>
 <section class="section-card"><h2>Статистика своей рекламы</h2><p class="subtle">Агрегированные показы и клики за день UTC. Персональные данные посетителей в отчёт не передаются. Доход и статистика сетевой рекламы доступны в кабинетах Яндекса и VK.</p><div style="overflow-x:auto"><table><thead><tr><th>Дата</th><th>Кампания</th><th>Платформа</th><th>Показы</th><th>Клики</th></tr></thead><tbody>${metrics||'<tr><td colspan="5">Событий пока нет.</td></tr>'}</tbody></table></div></section>`;
}
function advertisingAdminResult(data){v3Admin.data=data;v3Admin.key=adminKey();v3Admin.error='';render();toast('Рекламные настройки сохранены')}
document.addEventListener('click',event=>{
 const edit=event.target.closest('[data-ad-edit]');if(edit){advertisingAdminState.edit=edit.dataset.adEdit;render();setTimeout(()=>document.getElementById('ads-campaign-form')?.scrollIntoView({block:'start'}),0);}
 if(event.target.closest('[data-ad-new]')){advertisingAdminState.edit=null;render();}
 const stop=event.target.closest('[data-ad-stop]');if(stop)showModal('Остановить кампанию',`<form id="ads-stop-form" class="stack"><input type="hidden" name="id" value="${adEscape(stop.dataset.adStop)}"><label class="field">Основание<input name="reason" required maxlength="1000"></label><button class="btn btn-danger" type="submit">Остановить</button></form>`,'');
 if(event.target.closest('[data-ad-preview]')){const form=document.getElementById('ads-campaign-form'),data=new FormData(form),box=document.getElementById('ads-preview');box.hidden=false;box.innerHTML=`<div class="own-ad"><span class="ad-label">Предпросмотр · Реклама · ${adEscape(data.get('advertiser'))}</span><strong>${adEscape(data.get('title'))}</strong><p>${adEscape(data.get('body'))}</p><span class="own-ad-cta">Подробнее →</span></div>`;}
});
document.addEventListener('submit',async event=>{
 const form=event.target;if(!['ads-settings-form','ads-campaign-form','ads-stop-form'].includes(form.id))return;event.preventDefault();const button=form.querySelector('[type=submit]');if(button.disabled)return;button.disabled=true;
 const owner=accessToken,fd=new FormData(form);try{
  let path,data;
  if(form.id==='ads-settings-form'){
   path='/admin/ads/settings';data={revision:v3Admin.data.settings.revision,enabled:fd.has('enabled'),test:fd.has('test'),policyApproved:fd.has('policyApproved'),terms:{yandex:fd.has('termsYandex'),vk:fd.has('termsVk')},frameOrigin:fd.get('frameOrigin'),reason:fd.get('reason'),rules:[...form.querySelectorAll('[data-ad-rule]')].map(node=>{const [context,placement]=node.dataset.adRule.split(':');return {context,placement,provider:node.querySelector('[name=provider]').value,blockId:node.querySelector('[name=blockId]').value,clientId:node.querySelector('[name=clientId]').value,slotId:node.querySelector('[name=slotId]').value,fallback:node.querySelector('[name=fallback]').checked,platformApproved:node.querySelector('[name=platformApproved]').checked};})};
  }else if(form.id==='ads-stop-form'){
   const current=v3Admin.data.campaigns.find(c=>c.id===fd.get('id'));if(!current)throw Error('Кампания уже изменилась');data={...current,active:false,reason:fd.get('reason')};path='/admin/ads/campaigns';
  }else{
   const current=v3Admin.data.campaigns.find(c=>c.id===advertisingAdminState.edit),image=form.querySelector('[name=image]').files[0];
   data={...Object.fromEntries(fd),...(current?{id:current.id,revision:current.revision}:{}),active:fd.has('active'),labelConfirmed:fd.has('labelConfirmed'),contexts:Object.keys(advertisingContextLabels).filter(k=>fd.has('context:'+k)),placements:Object.keys(advertisingPlacementLabels).filter(k=>fd.has('placement:'+k)),startsAt:fd.get('startsAt')?new Date(fd.get('startsAt')).getTime():null,endsAt:fd.get('endsAt')?new Date(fd.get('endsAt')).getTime():null,imageUrl:fd.has('removeImage')?'':current?.imageUrl||''};
   delete data.image;if(image)data.imageData=await compressPhoto(image,650000);path='/admin/ads/campaigns';
  }
  const result=await api(path,'POST',data);if(owner!==accessToken)return;hideModal();advertisingAdminResult(result);
 }catch(error){if(owner===accessToken)toast(error.message)}finally{button.disabled=false}
});
