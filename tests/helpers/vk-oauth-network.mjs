// Isolated test-process preload. Production never imports this file.
const endpoint=process.env.VK_OAUTH_FIXTURE_ORIGIN;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint||''))throw Error('Missing local OAuth fixture');
const realFetch=globalThis.fetch;
globalThis.fetch=(url,options)=>{
 const u=new URL(url);
 if(u.hostname==='id.vk.com'){if(u.pathname!=='/oauth2/auth')throw Error('Unexpected VK ID request');return realFetch(endpoint+'/oauth/token',options);}
 if(u.hostname==='api.vk.com')return realFetch(endpoint+'/vk/'+u.pathname.split('/').at(-1),options);
 return realFetch(url,options);
};
