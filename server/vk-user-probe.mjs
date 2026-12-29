import {readFile} from 'node:fs/promises';
import {fail} from './lifecycle.mjs';
import {verifyVkUserLaunch,VK_USER_APP_ID} from './vk-user-launch.mjs';
const base='/vk-miniapp/', endpoint=base+'user-probe', asset=endpoint+'.js';
export function createVkUserProbe(env=process.env,clock=Date.now){
 // Read-only, mutually exclusive with public authentication. Never use a wall credential.
 const enabled=env.VK_MINIAPP_USER_PROBE_ENABLED==='true'&&env.VK_MINIAPP_USER_AUTH_ENABLED!=='true'&&
  String(env.VK_MINIAPP_ID)===VK_USER_APP_ID&&String(env.VK_OAUTH_CLIENT_ID)==='54973446'&&
  env.VK_MINIAPP_ORIGIN==='https://api.vputipoputka.ru'&&env.PUBLIC_ORIGIN==='https://vputipoputka.ru'&&
  typeof env.VK_MINIAPP_USER_SECRET==='string'&&!!env.VK_MINIAPP_USER_SECRET.trim();
 async function handle(req,res,url,{readBody,send,rate}){
  const path=url.pathname;
  if(![endpoint,asset].includes(path)&&!(enabled&&[base,base+'bridge.js'].includes(path)))return false;
  if(!enabled)throw fail('Диагностика отключена',404);
  res.setHeader('cache-control','no-store');res.setHeader('referrer-policy','no-referrer');
  if(req.method==='GET'&&[asset,base+'bridge.js'].includes(path)){
   res.setHeader('content-type','text/javascript; charset=utf-8');
   res.end(await readFile(path===asset?new URL('./vk-user-probe-client.js',import.meta.url):new URL('../node_modules/@vkontakte/vk-bridge/dist/browser.min.js',import.meta.url)));return true;
  }
  if(req.method==='GET'&&path===base){
   rate();res.removeHeader('x-frame-options');
   res.setHeader('content-security-policy',"default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors https://vk.ru https://vk.com https://*.vk.ru https://*.vk.com");
   res.setHeader('content-type','text/html; charset=utf-8');
   res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>По пути — проверка входа VK</title><main><h1>Проверка запуска ВКонтакте</h1><p>Проверим подпись текущего запуска. Аккаунт, привязка и сессия не создаются; данные не сохраняются.</p><button id="verify" disabled>Проверить запуск</button><p id="result" role="status">Подготавливаем проверку…</p><p><a href="https://vputipoputka.ru/" target="_blank" rel="noopener noreferrer">Открыть обычный сайт</a></p></main><script defer src="/vk-miniapp/bridge.js"></script><script defer src="/vk-miniapp/user-probe.js"></script></html>');
   return true;
  }
  if(req.method==='POST'&&path===endpoint){
   rate();
   if(req.headers.origin!==env.VK_MINIAPP_ORIGIN)throw fail('Origin не разрешён',403);
   if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))throw fail('Требуется application/json',415);
   const body=await readBody(req);
   // Only the pure signature verifier receives this copied flag. No production auth callback.
   if(!verifyVkUserLaunch(body?.initData,{...env,VK_MINIAPP_USER_AUTH_ENABLED:'true'},clock()))
    throw fail('Подпись или срок запуска не подтверждены',403);
   send(res,{ok:true});return true;
  }
  throw fail('Метод не поддерживается',405);
 }
 return {handle};
}
