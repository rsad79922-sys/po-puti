import {createHmac,timingSafeEqual} from 'node:crypto';

// Dedicated user-authentication key, never the publication OAuth or group key.
export const VK_USER_APP_ID='54885524';
export const VK_USER_DISCLOSURE_VERSION='vk-user-auth-v1';
export function verifyVkUserLaunch(raw,env=process.env,now=Date.now()){
 const secret=env.VK_MINIAPP_USER_SECRET;
 if(env.VK_MINIAPP_USER_AUTH_ENABLED!=='true'||typeof secret!=='string'||!secret.trim()||
  typeof raw!=='string'||!raw.length||raw.length>16384||!Number.isFinite(now))return null;
 const fields=new URLSearchParams(raw);
 if(new Set(fields.keys()).size!==fields.size)return null;
 const signature=fields.get('sign');
 if(!signature||!/^[A-Za-z0-9_-]{43}$/.test(signature))return null;
 if(fields.get('vk_app_id')!==VK_USER_APP_ID)return null;
 const external=fields.get('vk_user_id'),ts=fields.get('vk_ts');
 if(!external||!/^[1-9][0-9]{0,18}$/.test(external)||BigInt(external)>9223372036854775807n||
    !ts||!/^\d{10}$/.test(ts))return null;
 const age=now-Number(ts)*1000;
 if(age< -30000||age>300000)return null;
 // VK signs only vk_* parameters, sorted by key and URL-form encoded.
 const signed=new URLSearchParams([...fields].filter(([key])=>key.startsWith('vk_')));
 signed.sort();
 const mac=createHmac('sha256',secret).update(signed.toString()).digest('base64url');
 // Compare canonical encoded bytes to reject alternate base64 padding bits.
 if(!timingSafeEqual(Buffer.from(mac),Buffer.from(signature)))return null;
 return {external,name:'Попутчик VK',signature:'vk:'+signature};
}
