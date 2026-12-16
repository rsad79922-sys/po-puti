import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fail} from './lifecycle.mjs';
const base='/vk-miniapp/',paths=new Set([base,base+'bridge.js',base+'client.js',base+'connect',base+'status']);
export function createVkMiniApp({oauth,env=process.env,clock=Date.now}={}){
 let origin='';try{const u=new URL(env.VK_MINIAPP_ORIGIN);if(u.protocol==='https:'&&u.origin===env.VK_MINIAPP_ORIGIN)origin=u.origin;}catch{}
 const appId=String(env.VK_MINIAPP_ID||''),configured=!!(oauth?.configured&&origin&&/^\d{1,20}$/.test(appId)&&appId===env.VK_OAUTH_CLIENT_ID);
 const flows=new Map(),lifetime=300000;
 function clean(){for(const [id,expiry]of flows)if(expiry<=clock())flows.delete(id);}
 function page(res){
  clean();if(flows.size>=32)throw fail('Слишком много попыток подключения. Повторите позже.',429);
  const token=randomBytes(32).toString('base64url'),nonce=randomBytes(18).toString('base64url');flows.set(token,clock()+lifetime);
  const config={appId:Number(appId),nonce:token,connect:base+'connect',status:base+'status'};
  res.removeHeader('x-frame-options');res.setHeader('content-type','text/html; charset=utf-8');
  res.setHeader('content-security-policy',"default-src 'none'; script-src 'self' 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors https://vk.ru https://vk.com https://*.vk.ru https://*.vk.com");
  res.end([
   '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>По пути — подключение ВКонтакте</title>',
   '<style nonce="'+nonce+'">body{font:18px system-ui;max-width:640px;margin:32px auto;padding:24px;color:#172536;background:#f8fafc}h1{font-size:30px}button,a{display:block;margin-top:24px;padding:16px;border:0;border-radius:12px;background:#087cff;color:#fff;text-align:center;text-decoration:none;font:inherit}button{width:100%;cursor:pointer}button:disabled{opacity:.5}[hidden]{display:none}small{display:block;margin-top:20px;color:#576778;line-height:1.5}</style></head><body>',
   '<h1>По пути · ВКонтакте</h1><p id="message">Подключите автоматическую публикацию поездок в сообществе «По пути». Подтвердите доступ аккаунтом администратора сообщества.</p>',
   '<button id="connect">Подключить публикации</button><button id="retry" hidden>Повторить подключение</button><a id="publication" hidden target="_blank" rel="noopener noreferrer">Открыть объявление ВКонтакте</a><small id="expiry"></small>',
   '<script type="application/json" id="miniapp-config" nonce="'+nonce+'">'+JSON.stringify(config)+'</script>',
   '<script defer src="'+base+'bridge.js"></script><script defer src="'+base+'client.js"></script></body></html>'
  ].join(''));
 }
 async function handle(req,res,url,{readBody,send,rate}){
  if(!paths.has(url.pathname)&&url.pathname!=='/vk-connect')return false;
  if(url.pathname==='/vk-connect'){if(!configured)return false;if(req.method!=='GET')return false;res.writeHead(303,{location:'https://vk.ru/app'+appId,'cache-control':'no-store','referrer-policy':'no-referrer'});res.end();return true;}
  if(!configured)throw fail('Подключение мини-приложения ещё не настроено',503);
  res.setHeader('cache-control','no-store');res.setHeader('referrer-policy','no-referrer');
  if(req.method==='GET'&&url.pathname===base){rate();page(res);return true;}
  if(req.method==='GET'&&[base+'bridge.js',base+'client.js'].includes(url.pathname)){
   const path=url.pathname===base+'bridge.js'?new URL('../node_modules/@vkontakte/vk-bridge/dist/browser.min.js',import.meta.url):new URL('./vk-miniapp-client.js',import.meta.url);
   const body=await readFile(path);res.setHeader('content-type','text/javascript; charset=utf-8');res.end(body);return true;
  }
  if(req.method==='GET'&&url.pathname===base+'status'){send(res,{...oauth.status(),miniappConfigured:true});return true;}
  if(req.method==='POST'&&url.pathname===base+'connect'){
   rate();
   if(req.headers.origin!==origin)throw fail('Origin не разрешён',403);
   if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))throw fail('Требуется application/json',415);
   const body=await readBody(req),id=body?.nonce;
   clean();if(typeof id!=='string'||!/^[\w-]{43}$/.test(id)||!flows.has(id))throw fail('Обновите страницу подключения и повторите попытку',409);
   flows.delete(id);
   try{const state=await oauth.connectMiniApp(body.accessToken,{expires:body.expires});send(res,state);}
   catch(e){const code=e?.oauthCode||'',transient=/network|response|rate_limited|busy|_api_(?:1|6|9|10|29|429)$/.test(code);
    const message=transient?'ВК временно не отвечает. Повторите подключение позже.':code==='vk_community_admin_rights_required'?'Этот аккаунт не является администратором сообщества «По пути». Выберите аккаунт администратора.':code==='vk_wall_scope_required'?'ВК не предоставил право публикации на стене. При повторном подключении разрешите этот доступ.':code.endsWith('_expired')?'Срок разрешения ВК закончился. Повторите подключение.':code.endsWith('_ip_restricted')?'ВК ограничил действие выданного ключа текущим подключением. Автоматические публикации пока не подключены.':/^vk_api_5(?:_|$)/.test(code)?'ВК отклонил выданный ключ авторизации. Диагностика сохранена для проверки подключения.':'Не удалось подтвердить подключение ВК. Диагностика сохранена для проверки.';
    throw fail(message,transient?503:403);
   }
   return true;
  }
  throw fail('Метод не поддерживается',405);
 }
 return {configured,handle};
}
