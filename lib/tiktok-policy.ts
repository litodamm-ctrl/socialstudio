export type TikTokCreator = {creator_nickname?:string;creator_username?:string;privacy_level_options:string[];comment_disabled:boolean;duet_disabled?:boolean;stitch_disabled?:boolean;max_video_post_duration_sec?:number};
export type TikTokMedia = 'photo'|'video';
export type TikTokPostOptions = {media?:TikTokMedia;title:string;description:string;privacy:string;allowComments:boolean;allowDuet?:boolean;allowStitch?:boolean;commercial:boolean;ownBrand:boolean;paidPartnership:boolean;consent:boolean;scheduledAt:string};
export const TIKTOK_VIDEO_CAPTION_LIMIT=2200;
export function validateTikTokPost(raw:Record<string,unknown>,creator:TikTokCreator,audited:boolean,now=Date.now(),media:TikTokMedia='photo'):TikTokPostOptions {
  if(raw.consent!==true) throw new Error('Confirma el consentimiento de publicación y uso de música de TikTok.');
  if(typeof raw.privacy!=='string' || !creator.privacy_level_options.includes(raw.privacy)) throw new Error('Selecciona una privacidad disponible para esta cuenta.');
  if(!audited && raw.privacy!=='SELF_ONLY') throw new Error('TikTok requiere la auditoría de Direct Post para publicar de forma pública.');
  const title=typeof raw.title==='string'?raw.title.trim():'';
  const description=typeof raw.description==='string'?raw.description.trim():'';
  if(media==='video') {
    // En video, TikTok usa un solo texto (el pie del video) de hasta 2.200 caracteres.
    if(!description || description.length>TIKTOK_VIDEO_CAPTION_LIMIT) throw new Error('El texto del video admite hasta 2.200 caracteres.');
  } else if(!title || title.length>90 || description.length>4000) throw new Error('El título admite 90 caracteres y la descripción 4.000.');
  if(raw.allowComments===true && creator.comment_disabled) throw new Error('Esta cuenta no permite comentarios.');
  if(media==='video' && raw.allowDuet===true && creator.duet_disabled) throw new Error('Esta cuenta no permite dúos.');
  if(media==='video' && raw.allowStitch===true && creator.stitch_disabled) throw new Error('Esta cuenta no permite stitch.');
  if(raw.commercial===true && raw.ownBrand!==true && raw.paidPartnership!==true) throw new Error('Selecciona qué tipo de contenido comercial vas a publicar.');
  if(raw.commercial===true && raw.paidPartnership===true && raw.privacy==='SELF_ONLY') throw new Error('Una colaboración pagada no puede ser privada.');
  const scheduledAt=typeof raw.scheduledAt==='string'?raw.scheduledAt:'';
  const time=Date.parse(scheduledAt);
  if(!Number.isFinite(time) || time<now+60_000 || time>now+31*86400_000) throw new Error('Elige una fecha futura, entre un minuto y 31 días.');
  return {media,title:media==='video'?'':title,description,privacy:raw.privacy,allowComments:raw.allowComments===true,allowDuet:media==='video'&&raw.allowDuet===true,allowStitch:media==='video'&&raw.allowStitch===true,commercial:raw.commercial===true,ownBrand:raw.commercial===true&&raw.ownBrand===true,paidPartnership:raw.commercial===true&&raw.paidPartnership===true,consent:true,scheduledAt:new Date(time).toISOString()};
}
export function photoPostBody(options:TikTokPostOptions,url:string,isAigc:boolean) {
  return {media_type:'PHOTO',post_mode:'DIRECT_POST',is_aigc:isAigc,post_info:{title:options.title,description:options.description,privacy_level:options.privacy,disable_comment:!options.allowComments,auto_add_music:false,brand_content_toggle:options.paidPartnership,brand_organic_toggle:options.ownBrand},source_info:{source:'PULL_FROM_URL',photo_cover_index:0,photo_images:[url]}};
}
export function videoPostBody(options:TikTokPostOptions,url:string,isAigc:boolean) {
  return {post_info:{title:options.description,privacy_level:options.privacy,disable_comment:!options.allowComments,disable_duet:!options.allowDuet,disable_stitch:!options.allowStitch,video_cover_timestamp_ms:1000,brand_content_toggle:options.paidPartnership,brand_organic_toggle:options.ownBrand,is_aigc:isAigc},source_info:{source:'PULL_FROM_URL',video_url:url}};
}
// Endpoint y cuerpo de Direct Post según el tipo de pieza guardado en la cola.
export function directPostRequest(options:TikTokPostOptions,url:string,isAigc:boolean) {
  return options.media==='video'?{path:'post/publish/video/init/',body:videoPostBody(options,url,isAigc)}:{path:'post/publish/content/init/',body:photoPostBody(options,url,isAigc)};
}
export const TIKTOK_MEDIA_TYPES:Record<string,{media:TikTokMedia;contentType:string}>={Imagen:{media:'photo',contentType:'image/jpeg'},Reel:{media:'video',contentType:'video/mp4'}};
