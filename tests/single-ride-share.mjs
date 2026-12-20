import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const contents = await readFile(process.argv[2] || new URL('../www/features-v5.js',import.meta.url), 'utf8');
const selector = "[data-share-bot-ride]";
const listener = contents.split('\n').find(line =>
  line.startsWith("document.addEventListener('click',") && line.includes(selector));
assert(listener,'production share handler must be found');
const url = 'https://po-puti.test/r/Synth1234_-x/app';
const ride = {id:'ride-test',from:'Нефтекамск',to:'Ижевск',date:'2027-01-03',time:'17:00',price:800};
let handler, shareData, fallbackBody;
const base = {
 document:{addEventListener:(kind,cb)=>{assert.equal(kind,'click');handler=cb}},
 api:async(path,method,payload)=>{
  assert.equal(path,'/bots/invite');
  assert.equal(method,'POST');
  assert.equal(payload.rideId,ride.id);
  return {links:{app:url}};
 },
 db:{rides:[ride]}, seatsLeft:()=>4, money:n=>n+' ₽', safe:s=>s,
 showModal:(_title,body)=>{fallbackBody=body},
 toast:s=>assert.fail(s),
};
const event = {target:{closest:s=>s===selector?{dataset:{shareBotRide:ride.id}}:null}};
vm.runInNewContext(listener,{...base,navigator:{share:async data=>{shareData=data}}});
await handler(event);
assert.deepEqual(Object.keys(shareData),['text'],'provide a single text item to the mobile share sheet');
assert.deepEqual(shareData.text.match(/https?:\/\/[^\s]+/g),[url]);
assert.match(shareData.text,/Нефтекамск → Ижевск/);
assert.match(shareData.text,/Свободных мест: 4\. 800 ₽/);
assert.equal(fallbackBody,undefined);
vm.runInNewContext(listener,{...base,navigator:{}});
await handler(event);
assert.equal(fallbackBody.split(url).length-1,1,'desktop fallback must also contain exactly one ride link');
console.log('PASS: native share and fallback include ride details and exactly one existing short ride URL');
