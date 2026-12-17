import {env} from '@/lib/runtime';
import {tiktokDb} from '@/lib/tiktok';
const SERVED_TYPES=new Set(['image/jpeg','video/mp4']);
// Rango de bytes "bytes=inicio-fin" (TikTok puede descargar videos por partes).
function parseRange(header:string|null,size:number) {
 const match=header?.match(/^bytes=(\d*)-(\d*)$/);if(!match||(!match[1]&&!match[2]))return null;
 let start=match[1]?Number(match[1]):size-Number(match[2]);let end=match[1]&&match[2]?Number(match[2]):size-1;
 if(!match[1]){start=Math.max(0,start);end=size-1;}
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||start>=size)return 'invalid' as const;
 return {start,end:Math.min(end,size-1)};
}
export async function GET(request:Request,context:{params:Promise<{token:string}>}) {
 const {token}=await context.params;if(!/^[A-Za-z0-9_-]{64}$/.test(token)||!env.BUCKET)return new Response('Not found',{status:404});
 const db=await tiktokDb();
 const job=await db.prepare(`SELECT j.media_url,j.owner_id FROM tiktok_jobs j JOIN tiktok_accounts a ON a.id=j.account_id AND a.owner_id=j.owner_id AND a.open_id=j.open_id
  WHERE j.media_token=? AND j.media_expires>? AND j.status IN ('sending','processing') AND a.active=1`).bind(token,Date.now()).first<{media_url:string;owner_id:string}>();
 const id=job?.media_url.match(/^\/api\/media\/([a-f0-9-]{36})$/i)?.[1];if(!job||!id)return new Response('Not found',{status:404});
 const key=`media/${id}`;const head=await env.BUCKET.head(key);
 const contentType=head?.httpMetadata?.contentType||'';
 if(!head || head.customMetadata?.ownerId!==job.owner_id || !SERVED_TYPES.has(contentType))return new Response('Not found',{status:404});
 const headers:Record<string,string>={'content-type':contentType,'accept-ranges':'bytes','cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
 const range=parseRange(request.headers.get('range'),head.size);
 if(range==='invalid')return new Response(null,{status:416,headers:{...headers,'content-range':`bytes */${head.size}`}});
 if(range){
  const length=range.end-range.start+1;
  const part=request.method==='HEAD'?null:await env.BUCKET.get(key,{range:{offset:range.start,length}});
  return new Response(part?.body??null,{status:206,headers:{...headers,'content-length':String(length),'content-range':`bytes ${range.start}-${range.end}/${head.size}`}});
 }
 const object=request.method==='HEAD'?null:await env.BUCKET.get(key);
 return new Response(object?.body??null,{headers:{...headers,'content-length':String(head.size)}});
}

export const HEAD=GET;
