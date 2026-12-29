import {randomUUID,randomBytes} from 'node:crypto';
import {BOT_MENU,botDay,botCity} from './bots.mjs';
import {fail} from './lifecycle.mjs';
import {parseVkTimeRange} from './vk-route-filters.mjs';
const nonce=()=>randomBytes(4).toString('hex');
const button=(label,cmd)=>({label,cmd});
const done=button('Главное меню','menu');
const number=(s,min,max)=>/^\d+$/.test(s)&&Number(s)>=min&&Number(s)<=max?Number(s):null;

export function botConversations(c) {
 const {life,identity,actor,state,setState,enqueue,appUrl,buttonsApp,trip,tripText,tripButtons}=c;
 const {all,get,run,clock}=life;
 return async function handle(inbox,update) {
  const id=inbox.identity_id;let sequence=0;
  const send=(text,buttons=[[done]],menu=false,extra={})=>enqueue(id,'reply:'+inbox.id+':'+sequence++,'dialog',null,{text,buttons,menu,...extra});
  const card=(r,suffix='',buttons=tripButtons(r),extra={})=>send('',buttons,false,{rideId:r.id,suffix,...extra});
  const set=s=>setState(id,s);
  const today=new Date(clock()).toISOString().slice(0,10);
  let text=update.text.trim(),s=state(id),i=identity(id);
  const call=(...args)=>c.call(...args,{platform:i.platform});
  const command=BOT_MENU.find(([label,cmd])=>text===label||text===cmd)?.[1];if(command)text=command;
  if(update.callbackId)void c.transport?.acknowledge(i,update.callbackId).catch(()=>{});
  function menu(message='По пути — найдите попутчиков или предложите поездку.') {
   set({});const rows=[];for(let n=0;n<BOT_MENU.length;n+=2)rows.push(BOT_MENU.slice(n,n+2).map(([label,cmd])=>button(label,cmd)));
   send(message,rows,true);
  }
  function needAccount(pending) {
   if(actor(id,false))return false;
   const url=c.issueLink(id,pending);
   send('Привяжите существующий аккаунт «По пути» или зарегистрируйтесь на сайте.\n1. Откройте ссылку и войдите в свой аккаунт.\n2. Проверьте платформу и ID чата.\n3. Нажмите «Получить код» на сайте.\n4. Отправьте шестизначный код сюда.\nСсылка действует 10 минут. Пароли в бот не отправляйте.',[[{label:'Привязать аккаунт',url}],[done]]);return true;
  }
  async function begin(flow,editId) {
   if(flow!=='search'&&needAccount({command:flow}))return;
   const u=actor(id,false);
   set({flow,step:'from',data:{clientKey:'bot_'+randomUUID(),car:u?.car||''},editId});
   send('Введите город отправления (не менее 2 букв). Подсказки появятся после отправки текста.');
  }
  async function results(data,cursor) {
   const p=new URLSearchParams({from:data.from,to:data.to,date:data.date,seats:String(data.passengers),type:'private'});if(cursor)p.set('cursor',cursor);
   const result=await c.search(p,5),items=result.items;
   set({flow:'results',data,cursor:result.nextCursor});
   send(items.length?'Найденные поездки. Бронирование подтверждает водитель.':'Подходящих поездок пока нет.',[[button('🔔 Подписаться на маршрут','subscribe')],[done]]);
   for(const r of items){const live=trip(r.id,actor(id,false)?.id);card(live);}
   if(result.nextCursor)send('Продолжить поиск?',[[button('Ещё поездки','more')],[done]]);
  }
  function bookPrompt(rideId,qty) {
   const r=trip(rideId,actor(id,false)?.id);
   if(r.cancelled||r.moderation_blocked||r.phase!=='scheduled'||r.available<qty)throw fail('Поездка недоступна или не хватает мест',409);
   if(needAccount({command:'book',rideId,seats:qty}))return;
   const key=nonce();set({flow:'book',rideId,seats:qty,key});
   card(r,`\n\nОтправить заявку на ${qty} мест? Места подтверждает водитель.`,[[button('Отправить заявку','confirmbook:'+key)],[done]]);
  }
  async function listTrips(offset=0) {
   if(needAccount({command:'trips'}))return;const u=actor(id);
   const rides=all('SELECT r.id FROM rides r WHERE r.driver_id=? OR EXISTS(SELECT 1 FROM requests WHERE ride_id=r.id AND user_id=?) ORDER BY r.date DESC,r.time DESC LIMIT 6 OFFSET ?',u.id,u.id,offset);
   if(!rides.length)send('У вас пока нет поездок.');
   for(const row of rides.slice(0,5)){
    let r;try{r=trip(row.id,u.id)}catch{continue;}
    const mine=get('SELECT * FROM requests WHERE ride_id=? AND user_id=?',r.id,u.id),own=r.driver_id===u.id;
    const labels={pending:'ожидает решения водителя',accepted:'подтверждена',rejected:'отклонена',cancelled:'отменена'};
    const buttons=[buttonsApp('/ride/'+r.id)];
    if(own){buttons.unshift([button('Заявки пассажиров','requests:'+r.id+':0'),button('Поделиться','share:'+r.id)]);if(r.phase==='scheduled'&&!r.cancelled)buttons.push([button('Отменить поездку','cancelride:'+r.id)]);}
    if(mine?.status==='accepted')buttons.push([button('Связаться с водителем','chat:'+mine.id)]);
    if(mine&&['pending','accepted'].includes(mine.status)&&r.phase==='scheduled')buttons.push([button('Отменить заявку','cancelrequest:'+mine.id)]);
    card(r,'',buttons,{requestId:mine?.id||null});
   }
   send('Мои поездки',[[...(rides.length>5?[button('Ещё','trips:'+String(offset+5))]:[]),done]]);
  }
  function vkFilterText(f){
   return '\nВремя отправления: '+(f.timeFrom!=null?f.timeFrom+'–'+f.timeTo:'любое (местное время)')+'\nМаксимальная цена места: '+(f.maxPrice!=null?f.maxPrice+' ₽':'без ограничения');
  }
  function storedVkFilter(sub){
   const f=get('SELECT * FROM vk_route_subscription_filters WHERE subscription_id=?',sub.id);
   return vkFilterText({timeFrom:f?.time_from,timeTo:f?.time_to,maxPrice:f?.max_price});
  }
  function subscriptions(offset=0) {
   const rows=all('SELECT * FROM bot_route_subscriptions WHERE identity_id=? ORDER BY created DESC,id LIMIT 6 OFFSET ?',id,offset);
   if(!rows.length)send('Подписок пока нет.');
   for(const sub of rows.slice(0,5))send(`${sub.origin} ${sub.reverse?'↔':'→'} ${sub.destination}\nДаты: ${sub.date_from} — ${sub.date_to}${i.platform==='vk'?storedVkFilter(sub):''}\n${sub.active&&sub.expires>clock()?'🔔 Включена':'🔕 Отключена или истекла'}\nДействует до: ${new Date(sub.expires).toISOString().slice(0,10)}`,[[button(sub.active?'Отключить':'Включить','subtoggle:'+sub.id),button('Изменить','subedit:'+sub.id)],[button('Удалить','subdelete:'+sub.id)]]);
   send('Управление подписками',[[button('Добавить маршрут','subscribe'),...(rows.length>5?[button('Ещё','subscriptions:'+String(offset+5))]:[])],[done]]);
  }
  async function requests(rideId,offset) {
   const u=actor(id),r=trip(rideId,u.id);if(r.driver_id!==u.id)throw fail('Это не ваша поездка',403);
   const items=all("SELECT q.*,u.name FROM requests q JOIN users u ON u.id=q.user_id WHERE q.ride_id=? AND q.status IN ('pending','accepted') AND q.expired_at IS NULL ORDER BY q.created LIMIT 6 OFFSET ?",rideId,offset);
   if(!items.length)send('Активных заявок нет.');
   for(const q of items.slice(0,5)){const b=[];if(q.status==='pending'&&!r.cancelled&&r.phase==='scheduled')b.push([button('Принять','accept:'+q.id),button('Отклонить','reject:'+q.id)]);if(q.status==='accepted')b.push([button('Написать пассажиру','chat:'+q.id)]);b.push(buttonsApp('/trips'));send('',b,false,{requestCardId:q.id});}
   if(items.length>5)send('Другие заявки',[[button('Ещё','requests:'+rideId+':'+(offset+5))],[done]]);
  }
  function subPreview() {
   s.step='preview';s.key=nonce();set(s);const d=s.data;
   send(`Подписка: ${d.from} ${d.reverse?'↔':'→'} ${d.to}\nПоездки с ${d.dateFrom} по ${d.dateTo}${i.platform==='vk'?vkFilterText(d):''}\nУведомления до ${new Date(d.expires).toISOString().slice(0,10)}.\nОповещения только по выбранному маршруту.`,[[button('Сохранить','savesub:'+s.key),button('Изменить','restart')],[done]]);
  }
  async function publishPreview() {
   const d=s.data,u=actor(id);d.routePoints=[d.fromPoint,d.toPoint];
   const quote=await call(u,'/api/routes/estimate','POST',d);
   if(quote.available){d.routeQuoteId=quote.routeQuoteId;d.duration=quote.durationMinutes;d.distanceM=quote.distanceM;}
   else {
    d.departureTimeZone=d.fromPoint.timeZone;d.destinationTimeZone=d.toPoint.timeZone;
    if(!d.estimatedDurationMinutes){s.step='duration';set(s);send(quote.reason+'\nВведите реальную длительность поездки по дороге в минутах (1–10080). Или вернитесь в меню и повторите расчёт позже.');return;}
   }
   s.step='preview';s.key=nonce();set(s);
   send(`Проверьте объявление:\n${d.from} → ${d.to}\n📅 ${d.date}, ${d.time} (${d.fromPoint.timeZone})\n💺 Мест: ${d.seats}\n💰 ${d.price} ₽ за место\n🚙 ${d.car}\nПосадка и высадка: выбранные центры городов\nДлительность: ${d.duration||d.estimatedDurationMinutes} мин.${d.distanceM?'\nДорога: '+Math.round(d.distanceM/1000)+' км':''}\n${d.routeQuoteId?'Маршрут рассчитан сервером.':'Длительность указана вами.'}`,[[button('Опубликовать','savepublish:'+s.key),button('Изменить','restart')],[done]]);
  }
  if(text==='/stop'||text==='stop') {if(i.user_id)run('UPDATE privacy_consents SET granted=0,updated_at=? WHERE user_id=? AND category=?',clock(),i.user_id,'bot_information_'+i.platform);run('UPDATE bot_identities SET active=0,marketing=0 WHERE id=?',id);run("UPDATE bot_outbox SET status='cancelled' WHERE identity_id=? AND status IN ('pending','retry')",id);return;}
  if(/^\/start(?:\s|$)/.test(text)||['Начать','начать','Start'].includes(text)||update.ref) {
   run('UPDATE bot_identities SET active=1 WHERE id=?',id);
   const ref=update.ref||text.split(/\s+/)[1]||'';
   const campaign=/^r_([\w-]{12})$/.exec(ref);const src=campaign?c.source(id,campaign[1]):null;
   if(i.platform==='telegram'){
    menu('Привет! Это «По пути» 🚗\n\nЗдесь можно найти попутчиков на междугороднюю поездку или предложить свободные места в своей машине.\n\nНажмите кнопку приложения внизу чата, чтобы посмотреть поездки.');
   }else menu();
   if(src?.ride_id){const r=trip(src.ride_id,actor(id,false)?.id);card(r);}return;
  }
  if(!i.active)return;
  if(text==='menu'||text==='/menu'||text==='/cancel'){menu();return;}
  if(text==='search'||text==='publish'||text==='subscribe'){await begin(text);return;}
  if(text==='restart'&&['publish','subscribe'].includes(s.flow)){await begin(s.flow,s.editId);return;}
  if(text==='more'&&s.flow==='results'){if(s.cursor)await results(s.data,s.cursor);return;}
  if(text==='trips'||/^trips:\d+$/.test(text)){await listTrips(Number(text.split(':')[1]||0));return;}
  if(text==='subscriptions'||/^subscriptions:\d+$/.test(text)){if(!needAccount({command:'settings'}))subscriptions(Number(text.split(':')[1]||0));return;}
  if(text==='help'){send('По пути — общие поездки в приложении и ботах.\nПоиск: отправляйте названия городов и выбирайте подсказки кнопками. Даты: ГГГГ-ММ-ДД, время: ЧЧ:ММ в часовом поясе города отправления.\nБронирование — заявка, которую подтверждает водитель. Оплата — вне приложения.\nАккаунт привязывается только на нашем сайте; пароль в чат не отправляйте.\n/stop — отключить сообщения. /start — включить снова. /menu — вернуться в меню.',[buttonsApp('/profile'),[done]]);return;}
  if(text==='app'){send('Откройте «По пути»; войдите в тот же аккаунт, чтобы видеть свои поездки и бронирования.',[buttonsApp('/search'),[done]]);return;}
  if(text==='profile'){
   if(needAccount({command:'profile'}))return;const u=actor(id);send(`👤 ${u.name}\n🚙 ${u.car||'Автомобиль не указан'}\nАккаунт связан с ${i.platform==='vk'?'ВКонтакте':'Telegram'}.`,[buttonsApp('/profile'),[done]]);return;
  }
  if(text==='settings'){
   send('⚙️ Настройки\nПодписки на маршруты управляются отдельно от информационных сообщений.\nДля полного отключения сообщений отправьте /stop.',[[button('Мои подписки','subscriptions')],[button(i.marketing?'Отключить информационные сообщения':'Даю согласие на информационные сообщения',i.marketing?'marketing:off':'marketing:on')],[button('Отключить привязку аккаунта','unlink')],[done]]);return;
  }
  if(text==='marketing:on'||text==='marketing:off'){
   const granted=text.endsWith(':on');if(granted&&needAccount({command:'settings'}))return;
   run('UPDATE bot_identities SET marketing=? WHERE id=?',Number(granted),id);
   if(actor(id,false))run('INSERT INTO privacy_consents VALUES(?,?,?,?,?) ON CONFLICT(user_id,category) DO UPDATE SET version=excluded.version,granted=excluded.granted,updated_at=excluded.updated_at',actor(id).id,'bot_information_'+i.platform,'bots-v1',Number(granted),clock());
   send(granted?'Согласие на информационные сообщения сохранено. Вы можете отключить их в настройках.':'Информационные сообщения отключены.');return;
  }
  if(text==='unlink'){send('Отключить привязку? Подписки и согласие на информационные сообщения в этом боте будут удалены.',[[button('Да, отключить','unlinkconfirm')],[done]]);return;}
  if(text==='unlinkconfirm'){c.unlink(id);send('Привязка отключена. Аккаунт и поездки сохранены в приложении.');return;}
  if(text==='invite'||text.startsWith('share:')) {
   const rideId=text.startsWith('share:')?text.slice(6):null;if(needAccount({command:'invite'}))return;const camp=c.campaign(actor(id),{rideId});
   const material=rideId?tripText(trip(rideId,actor(id).id)):'По пути — найдите водителя или пассажиров для междугородней поездки.';
   send(material+`\n\nПригласительные ссылки:\nTelegram: ${camp.links.telegram}\nВКонтакте: ${camp.links.vk}\nПриложение: ${camp.links.app}\n\nРазмещайте объявление сами в разрешённых администрацией сообществах.`,[[done]]);return;
  }
  let m=text.match(/^(ride|book|accept|reject|chat|cancelride|cancelrequest|subtoggle|subdelete|subedit):([\w-]{36})$/);
  if(m) {
   const [,action,target]=m;
   if(action==='ride'){const r=trip(target,actor(id,false)?.id);card(r,'',tripButtons(r),{details:true});return;}
   if(action==='book'){bookPrompt(target,s.data?.passengers||1);return;}
   if(needAccount({command:'trips'}))return;const u=actor(id);
   if(action==='accept'||action==='reject'){await call(u,'/api/requests/'+target+'/'+action,'POST',{});send(action==='accept'?'Заявка подтверждена.':'Заявка отклонена.');return;}
   if(action==='cancelride'||action==='cancelrequest'){const key=nonce();set({flow:'cancel',action,target,key});send('Подтвердите отмену. Участники получат уведомление.',[[button('Подтвердить отмену','confirmcancel:'+key)],[done]]);return;}
   if(action==='chat'){
    const q=get("SELECT * FROM requests WHERE id=? AND status='accepted'",target);if(!q)throw fail('Связь доступна после подтверждения заявки',403);const r=trip(q.ride_id,u.id);
    const peer=u.id===q.user_id?r.driver_id:u.id===r.driver_id?q.user_id:null;if(!peer)throw fail('Вы не участник поездки',403);
    set({flow:'chat',rideId:r.id,toId:peer});send('Введите сообщение участнику поездки. Оно появится в существующем чате приложения. Максимум 1200 символов.',[buttonsApp('/chat/'+r.id+'/'+peer),[done]]);return;
   }
   const sub=get('SELECT * FROM bot_route_subscriptions WHERE id=? AND identity_id=?',target,id);if(!sub)throw fail('Подписка не найдена',404);
   if(action==='subdelete')run('DELETE FROM bot_route_subscriptions WHERE id=?',target);
   if(action==='subtoggle'){if(!sub.active&&sub.expires<=clock())throw fail('Срок подписки истёк. Измените период.');run('UPDATE bot_route_subscriptions SET active=1-active WHERE id=?',target);}
   if(action==='subedit'){await begin('subscribe',target);return;}
   subscriptions();return;
  }
  m=text.match(/^requests:([\w-]{36}):(\d+)$/);if(m){await requests(m[1],Number(m[2]));return;}
  if(s.flow==='link') {
   const linked=c.finishLink(id,text);send('Аккаунт «'+linked.user.name+'» привязан. Данные общие с приложением.');
   if(linked.pending?.command==='book')bookPrompt(linked.pending.rideId,linked.pending.seats||1);
   else if(['publish','subscribe','search'].includes(linked.pending?.command))await begin(linked.pending.command);
   else menu('Привязка завершена. Выберите действие.');return;
  }
  if(s.flow==='book'&&text==='confirmbook:'+s.key) {
   const u=actor(id);await call(u,'/api/requests','POST',{rideId:s.rideId,seats:s.seats});set({});send('Заявка отправлена водителю. После его подтверждения получите уведомление и доступ к связи.',[[button('Мои поездки','trips')],buttonsApp('/ride/'+s.rideId)]);return;
  }
  if(s.flow==='cancel'&&text==='confirmcancel:'+s.key){const u=actor(id);await call(u,s.action==='cancelride'?'/api/rides/'+s.target+'/cancel':'/api/requests/'+s.target+'/cancel','POST',{});set({});send('Отмена сохранена.');return;}
  if(s.flow==='chat') {if(text.length>1200)throw fail('Не более 1200 символов');await call(actor(id),'/api/messages','POST',{rideId:s.rideId,toId:s.toId,text});set({});send('Сообщение отправлено в чат поездки.');return;}
  if(['search','subscribe','publish'].includes(s.flow)) {
   const d=s.data;
   if(s.step==='from'||s.step==='to') {
    m=text.match(/^pick:([\w]+):(\d)$/);
    if(m&&m[1]===s.choice){const p=s.choices?.[Number(m[2])];if(!p)throw fail('Выберите город из текущих подсказок');const name=p.name||p.address.replace(/ · центр города$/,'');d[s.step]=name;d[s.step+'Point']=p;
     if(s.step==='from'){s.step='to';set(s);send('Введите город назначения.');return;}
     if(botCity(d.from)===botCity(d.to))throw fail('Города отправления и назначения должны различаться');
     s.step=s.flow==='subscribe'?'dateFrom':'date';delete s.choices;set(s);send(s.flow==='subscribe'?'С какой даты искать поездки? Отправьте ГГГГ-ММ-ДД или выберите любую дату.':'Дата поездки: ГГГГ-ММ-ДД.',s.flow==='subscribe'?[[button('Любая дата','anydate')],[done]]:[[done]]);return;
    }
    const found=await c.places(text);s.choices=(found.items||[]).slice(0,5);s.choice=nonce();set(s);
    send(s.choices.length?'Выберите город:':found.reason||'Город не найден. Уточните полное название.',[...s.choices.map((p,n)=>[button((p.name||p.address).slice(0,60),'pick:'+s.choice+':'+n)]),[done]]);return;
   }
   if(s.step==='date'||s.step==='dateFrom') {
    const value=text==='anydate'?today:text;if(!botDay(value)||value<today)throw fail('Введите сегодняшнюю или будущую дату: ГГГГ-ММ-ДД');
    if(s.flow==='subscribe'){d.dateFrom=value;s.step='dateTo';set(s);send('До какой даты искать поездки? ГГГГ-ММ-ДД.',[[button('Без ограничения даты','anydate')],[done]]);return;}
    d.date=value;s.step=s.flow==='search'?'passengers':'time';set(s);send(s.step==='passengers'?'Сколько пассажиров? Отправьте число от 1 до 7.':'Время отправления ЧЧ:ММ в часовом поясе '+d.fromPoint.timeZone+'.');return;
   }
   if(s.step==='dateTo'){const value=text==='anydate'?'9999-12-31':text;if(!botDay(value)||value<d.dateFrom)throw fail('Конечная дата должна быть не раньше начальной');d.dateTo=value;s.step='reverse';set(s);send('Включить обратное направление?',[[button('Да','yes'),button('Нет','no')],[done]]);return;}
   function askExpiry(){s.step='expires';set(s);send('Сколько дней действует подписка? Отправьте число (1–3650) или дату окончания ГГГГ-ММ-ДД.',[[button('30 дней','30'),button('90 дней','90')],[button('До отключения','forever')],[done]]);}
   if(s.step==='reverse'){if(!['yes','no'].includes(text))throw fail('Выберите «Да» или «Нет»');d.reverse=text==='yes';
    if(i.platform==='vk'){s.step='vkTimeRange';set(s);send('В какое время отправления искать поездки? Местное время города отправления. Введите интервал ЧЧ:ММ–ЧЧ:ММ (например 07:00–12:00 или 22:00–06:00) либо пропустите.',[[button('Любое время','anytime')],[done]]);}
    else askExpiry();return;
   }
   if(s.step==='vkTimeRange'&&i.platform==='vk'&&s.flow==='subscribe'){
    const range=text==='anytime'?{timeFrom:null,timeTo:null}:parseVkTimeRange(text);
    if(!range)throw fail('Введите интервал ЧЧ:ММ–ЧЧ:ММ или нажмите «Любое время»');
    Object.assign(d,range);s.step='vkMaxPrice';set(s);send('Максимальная цена одного места в рублях: целое число 0–100000, или пропустите.',[[button('Без ограничения цены','anyprice')],[done]]);return;
   }
   if(s.step==='vkMaxPrice'&&i.platform==='vk'&&s.flow==='subscribe'){
    const value=text==='anyprice'?null:number(text,0,100000);
    if(text!=='anyprice'&&value===null)throw fail('Введите целую цену 0–100000 ₽ или нажмите «Без ограничения цены»');
    d.maxPrice=value;askExpiry();return;
   }
   if(s.step==='expires'){const days=number(text,1,3650);d.expires=text==='forever'?253402300799000:days?clock()+days*86400000:botDay(text)?Date.parse(text+'T23:59:59Z'):0;if(d.expires<=clock())throw fail('Укажите будущий срок действия подписки');subPreview();return;}
   if(s.step==='passengers'){const qty=number(text,1,7);if(!qty)throw fail('Количество пассажиров: от 1 до 7');d.passengers=qty;await results(d);return;}
   if(s.step==='time'){if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text))throw fail('Введите время в формате ЧЧ:ММ');d.time=text;s.step='seats';set(s);send('Сколько свободных мест? От 1 до 7.');return;}
   if(s.step==='seats'){d.seats=number(text,1,7);if(!d.seats)throw fail('Количество мест: от 1 до 7');s.step='price';set(s);send('Стоимость одного места в рублях (целое число 0–100000).');return;}
   if(s.step==='price'){const value=number(text,0,100000);if(value===null)throw fail('Введите целую стоимость 0–100000 ₽');d.price=value;s.step='car';set(s);send('Марка и модель автомобиля.',d.car?[[button(d.car.slice(0,60),'usecar')],[done]]:[[done]]);return;}
   if(s.step==='car'){const value=text==='usecar'?d.car:text;if(!value||value.length>90)throw fail('Укажите автомобиль, не более 90 символов');d.car=value;await publishPreview();return;}
   if(s.step==='duration'){d.estimatedDurationMinutes=number(text,1,10080);if(!d.estimatedDurationMinutes)throw fail('Укажите длительность в минутах, 1–10080');await publishPreview();return;}
   if(s.step==='preview'&&s.flow==='subscribe'&&text==='savesub:'+s.key){c.subscription(id,d,s.editId);set({});send('🔔 Подписка сохранена.',[[button('Мои подписки','subscriptions')],[done]]);return;}
   if(s.step==='preview'&&s.flow==='publish'&&text==='savepublish:'+s.key){const result=await call(actor(id),'/api/rides','POST',d);set({});send('Поездка опубликована в общей базе приложения. Подписанные пассажиры получат уведомление.',[[button('Поделиться поездкой','share:'+result.id)],buttonsApp('/ride/'+result.id),[done]]);return;}
  }
  send('Выберите действие в меню. Если кнопка устарела, начните действие заново.',[[done]]);
 };
}
