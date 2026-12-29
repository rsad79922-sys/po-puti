import {communityPublicationTransport} from './community-publications-transport.mjs';
const fail=code=>Object.assign(Error('VK wall edit verification failed; credentials redacted'),{publicationCode:code});
function postOf(value,group,postId){
 const posts=Array.isArray(value)?value:value?.items||[],post=posts.find(p=>String(p.owner_id)==='-'+group&&String(p.id)===postId);
 if(!post||post.is_deleted||String(post.from_id)!=='-'+group||typeof post.text!=='string'||!post.text.trim()||post.copy_history?.length||post.marked_as_ads||post.signer_id||post.geo||post.post_type&&post.post_type!=='post')throw fail('vk_promotion_post_not_safe');
 return post;
}
function attachmentKeys(post){
 const items=post.attachments??[];if(!Array.isArray(items))throw fail('vk_promotion_attachment_not_supported');
 const keys=items.map(a=>{
  const v=a?.[a.type];
  if(a.type==='link'){
   let url;try{url=new URL(v?.url)}catch{throw fail('vk_promotion_attachment_not_supported');}
   if(!['http:','https:'].includes(url.protocol)||url.username||url.password||/[\s,]/.test(v.url))throw fail('vk_promotion_attachment_not_supported');
   return v.url;
  }
  if(!['photo','video','audio','doc'].includes(a.type)||!/^[-]?\d+$/.test(String(v?.owner_id))||!/^\d+$/.test(String(v?.id))||Number(v.id)<=0||v.access_key!=null&&!/^[\w-]+$/.test(String(v.access_key)))throw fail('vk_promotion_attachment_not_supported');
  return a.type+v.owner_id+'_'+v.id+(v.access_key?'_'+v.access_key:'');
 });
 if(keys.filter(k=>/^https?:/.test(k)).length>1)throw fail('vk_promotion_attachment_not_supported');
 return keys;
}
export async function verifyVkWallUnchangedEdit(token,group,postId,{fetcher=fetch}={}){
 const transport=communityPublicationTransport({env:{VK_WALL_TOKEN:token},fetcher});
 async function call(method,data){const result=await transport.inspect('vk',method,data);if(!result.ok)throw fail('vk_promotion_'+result.code);return result.value;}
 const body={posts:'-'+group+'_'+postId};
 const before=postOf(await call('wall.getById',body),group,postId),attachments=attachmentKeys(before);
 // Deliberately edit the same approved existing post, no post/create/pin or blind retries.
 const response=await call('wall.edit',{owner_id:'-'+group,post_id:postId,message:before.text,attachments:attachments.join(',')});
 if(response!==1&&String(response?.post_id)!==postId)throw fail('vk_promotion_unconfirmed_edit');
 const after=postOf(await call('wall.getById',body),group,postId);
 if(after.text!==before.text||JSON.stringify(attachmentKeys(after))!==JSON.stringify(attachments))throw fail('vk_promotion_readback_mismatch');
 return true;
}
