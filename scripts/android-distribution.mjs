import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
export function distribution(channel=process.env.ANDROID_DISTRIBUTION||'direct'){
 if(!['direct','rustore'].includes(channel))throw Error('Unknown Android distribution');
 return {channel,package:channel==='rustore'?'ru.vputipoputka.poputi':'ru.poputi.app',namespace:'ru.poputi.app'};
}
export async function prepareDistribution(){
 const config=JSON.parse(await readFile('capacitor.config.json','utf8')),target=distribution();
 config.appId=target.package;
 await writeFile('capacitor.config.json',JSON.stringify(config,null,2)+'\n');
 console.log('ANDROID_DISTRIBUTION '+JSON.stringify(target));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await prepareDistribution();
