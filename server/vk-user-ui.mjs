import {readFile} from 'node:fs/promises';
import {VK_USER_APP_ID,VK_USER_DISCLOSURE_VERSION} from './vk-user-launch.mjs';
const base='/vk-miniapp/';
export function vkUserUiOrigin(env=process.env){
 if(env.VK_MINIAPP_USER_AUTH_ENABLED!=='true'||!env.VK_MINIAPP_USER_SECRET?.trim()||
  String(env.VK_MINIAPP_ID)!==VK_USER_APP_ID||String(env.VK_OAUTH_CLIENT_ID)===VK_USER_APP_ID)return '';
 try{const u=new URL(env.VK_MINIAPP_ORIGIN);return u.protocol==='https:'&&u.origin===env.VK_MINIAPP_ORIGIN?u.origin:'';}catch{return ''}
}
const assets=new Map([
 [base+'user-bootstrap.js',new URL('./vk-user-bootstrap.js',import.meta.url)],
 [base+'user-app.js',new URL('../www/app.js',import.meta.url)],
 [base+'user-features.js',new URL('../www/features-v5.js',import.meta.url)],
 [base+'bridge.js',new URL('../node_modules/@vkontakte/vk-bridge/dist/browser.min.js',import.meta.url)]
]);
export async function serveVkUserUi(req,res,pathname,env,rate){
 if(!vkUserUiOrigin(env)||req.method!=='GET'||(!assets.has(pathname)&&pathname!==base))return false;
 res.setHeader('cache-control','no-store');
 res.setHeader('referrer-policy','no-referrer');
 if(assets.has(pathname)){
  res.setHeader('content-type','text/javascript; charset=utf-8');
  res.end(await readFile(assets.get(pathname)));return true;
 }
 rate();
 res.removeHeader('x-frame-options');
 res.setHeader('content-security-policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src https://yandex.ru https://yandex.st https://yastatic.net; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors https://vk.ru https://vk.com https://*.vk.ru https://*.vk.com");
 res.setHeader('content-type','text/html; charset=utf-8');
 res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>По пути — ВКонтакте</title><link rel="stylesheet" href="/styles.css"><script defer src="${base}bridge.js"></script><script defer src="${base}user-bootstrap.js"></script></head><body><div id="app"></div><main id="vk-boot" data-disclosure-version="${VK_USER_DISCLOSURE_VERSION}" class="page" role="status"><h1>По пути</h1><p id="vk-status">Открываем мини-приложение ВКонтакте…</p><p><a href="https://vputipoputka.ru/" target="_blank" rel="noopener noreferrer">Открыть сайт отдельно</a></p></main><noscript>Для работы мини-приложения включите JavaScript.</noscript></body></html>`);
 return true;
}
