// Loaded only by the isolated bot suite via node --import. Production never imports this file.
const endpoint=process.env.BOT_FIXTURE_ORIGIN;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint||''))throw Error('Missing local bot fixture');
const realFetch=globalThis.fetch;
globalThis.fetch=(url,options)=>{
 const u=new URL(url);
 if(u.hostname==='api.telegram.org'||u.hostname==='api.vk.com')return realFetch(endpoint+(u.hostname==='api.telegram.org'?'/telegram/':'/vk/')+u.pathname.split('/').at(-1),options);
 return realFetch(url,options);
};
