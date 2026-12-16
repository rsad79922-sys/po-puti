import assert from 'node:assert/strict';
const original=globalThis.fetch,log=console.error,prior=process.env.POPUTI_VK_AUTH_TRACE_UNTIL,lines=[],secret='private-fixture-key-never-log',address='192.0.2.41';
let methodCalls=0;
try{
 globalThis.fetch=async()=>{methodCalls++;return new Response(JSON.stringify({error:{error_code:5,error_msg:'User authorization failed: access_token was given to another IP address '+address+' '+secret,request_params:[{key:'access_token',value:secret}]}}));};
 process.env.POPUTI_VK_AUTH_TRACE_UNTIL=String(Date.now()+10000);console.error=s=>lines.push(s);await import('../deploy/vk-auth-trace.mjs?active');
 const r=await fetch('https://api.vk.com/method/users.get');assert.equal(r.status,200);assert((await r.json()).error.error_msg.includes(secret),'actual provider response is unchanged for the existing caller');
 assert.equal(lines.length,1);const item=JSON.parse(lines[0].slice('VK_AUTH_TRACE '.length));assert.deepEqual(item,{method:'users.get',apiCode:5,reason:'ip_restricted',subcode:null});assert(!lines.join().includes(secret));assert(!lines.join().includes(address));
 await fetch('https://example.test/method/users.get');await fetch('https://api.vk.com/method/wall.post');assert.equal(lines.length,1,'observer is limited to read-only authentication validation');assert.equal(methodCalls,3);
 globalThis.fetch=async()=>new Response(JSON.stringify({error:{error_code:5,error_msg:secret}}));process.env.POPUTI_VK_AUTH_TRACE_UNTIL='0';await import('../deploy/vk-auth-trace.mjs?expired');await fetch('https://api.vk.com/method/users.get');assert.equal(lines.length,1,'observer becomes inert at its deadline even if cleanup has not run');
}finally{globalThis.fetch=original;console.error=log;if(prior===undefined)delete process.env.POPUTI_VK_AUTH_TRACE_UNTIL;else process.env.POPUTI_VK_AUTH_TRACE_UNTIL=prior;}
console.log('PASS: bounded auth observer preserves responses, logs only fixed reason categories, excludes credentials/IP/body, ignores other methods/hosts and expires automatically');
