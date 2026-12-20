import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const origin='https://po-puti.test';
const file=process.argv[2] || new URL('../www/sw.js',import.meta.url);
const sw=await readFile(file,'utf8');
let onFetch;
let network=0;
const context=vm.createContext({
 self:{location:{origin},addEventListener:(type,fn)=>{if(type==='fetch')onFetch=fn}},
 fetch:async()=>{network++;return new Response('UI shell',{headers:{'content-type':'text/html'}})},
 caches:{open:async()=>({put:async()=>{},match:async()=>undefined})},
 Request,Response,URL,AbortController,setTimeout,clearTimeout,
});
vm.runInContext(sw,context);
const route=(path,mode='navigate',method='GET')=>{
 let handled;
 onFetch({request:{url:new URL(path,origin).href,method,mode},respondWith:p=>{handled=p}});
 return handled;
};
for(const channel of ['app','vk','telegram']){
 for(const query of ['', '?utm_source=test']){
  assert.equal(route('/r/aB9_def5G-hI/'+channel+query),undefined,
   'referral redirect must pass to the browser: '+channel+query);
 }
}
assert.equal(network,0,'worker did not issue intermediary fetch');
assert.equal(route('/api/health'),undefined);
assert.equal(route('/r/aB9_def5G-hI/app','cors'),undefined);
assert.equal(await (await route('/#/ride/synthetic-ride')).text(),'UI shell');
assert.equal(await (await route('/ride/synthetic-ride')).text(),'UI shell');
assert.equal(await (await route('/r/aB9_def5G-hI/other')).text(),'UI shell');
assert.equal(await (await route('/r/short/app')).text(),'UI shell');
console.log('12 service-worker referral regression checks passed');
