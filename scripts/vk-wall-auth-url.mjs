// Legacy implicit-flow diagnostic for compatible owner-controlled apps.
// Server publishing uses the prepared /vk-connect PKCE flow instead.
// It never requests, receives or prints an access token.
import {randomBytes} from 'node:crypto';
const clientId=process.argv[2];if(!/^\d{1,20}$/.test(clientId||'')){console.error('Usage: node scripts/vk-wall-auth-url.mjs OWN_VK_CLIENT_ID');process.exitCode=1;}
else{
 console.error('Legacy diagnostic URL: VK may issue an expiring IP-bound token. For server publishing use Configure community ride publications → prepare-vk-oauth.');
 const url=new URL('https://oauth.vk.com/authorize');
 for(const [key,value] of Object.entries({client_id:clientId,display:'page',redirect_uri:'https://oauth.vk.com/blank.html',scope:'wall',response_type:'token',v:'5.199',state:randomBytes(24).toString('hex')}))url.searchParams.set(key,value);
 console.log(url.href);
}
