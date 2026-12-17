import { env } from "@/lib/runtime";
import { youtubeAccount, youtubeDb } from "@/lib/youtube";
import { validateYouTubePost } from "@/lib/youtube-policy";

const MAX_ITEMS = 50;

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  try {
    const db = await youtubeDb();
    const result = await db.prepare(`SELECT id, brand_id AS brandId, post_id AS postId, channel_id AS channelId, scheduled_at AS scheduledAt, status, video_id AS videoId, error
      FROM youtube_jobs WHERE owner_id = ? ORDER BY updated_at DESC LIMIT 1000`).bind(ownerId).all();
    return Response.json({ jobs: result.results ?? [] }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    console.error("Unable to load YouTube jobs", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo cargar lo programado en YouTube." }, { status: 503 });
  }
}

/** Programa uno o varios reels. Cada uno se valida por separado: un error no detiene a los demás. */
export async function POST(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  let input: Record<string, unknown>;
  try { input = await request.json() as Record<string, unknown>; }
  catch { return Response.json({ error: "No se pudieron leer los datos." }, { status: 400 }); }
  const items = Array.isArray(input.items) ? input.items as Array<Record<string, unknown>> : [];
  if (!items.length || items.length > MAX_ITEMS) return Response.json({ error: `Elige entre 1 y ${MAX_ITEMS} reels.` }, { status: 400 });
  if (input.consent !== true) return Response.json({ error: "Confirma que autorizas publicar estos reels en YouTube." }, { status: 400 });
  if (!env.BUCKET) return Response.json({ error: "El almacenamiento no está disponible." }, { status: 503 });
  const brandId = typeof input.brandId === "string" ? input.brandId : "";
  try {
    const db = await youtubeDb();
    const account = await youtubeAccount(db, ownerId, brandId);
    if (!account) return Response.json({ error: "Conecta primero el canal de YouTube de esta marca." }, { status: 409 });
    const results: Array<{ postId: string; error?: string }> = [];
    for (const item of items) {
      const postId = typeof item?.postId === "string" ? item.postId : "";
      try {
        const options = validateYouTubePost({ ...item, privacy: input.privacy, madeForKids: input.madeForKids, synthetic: input.synthetic });
        const post: { media_url: string } | null = await db.prepare(`SELECT p.media_url FROM posts p JOIN brand_registry b ON b.owner_id = p.owner_id AND b.name = p.brand
          WHERE p.id = ? AND p.owner_id = ? AND p.media_type = 'Reel' AND b.id = ? AND b.active = 1`).bind(postId, ownerId, brandId).first<{ media_url: string }>();
        const mediaId: string | undefined = post?.media_url.match(/^\/api\/media\/([a-f0-9-]{36})$/i)?.[1];
        const object: R2Object | null = mediaId ? await env.BUCKET.head(`media/${mediaId}`) : null;
        if (!post || !object || object.customMetadata?.ownerId !== ownerId || object.httpMetadata?.contentType !== "video/mp4") throw new Error("Este reel no tiene un video disponible.");
        const now = Date.now();
        const saved = await db.prepare(`INSERT INTO youtube_jobs (id, owner_id, brand_id, post_id, account_id, channel_id, media_url, options, scheduled_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, post_id, channel_id) DO UPDATE SET account_id = excluded.account_id, brand_id = excluded.brand_id,
          media_url = excluded.media_url, options = excluded.options, scheduled_at = excluded.scheduled_at, status = 'queued', upload_url = NULL, video_id = NULL,
          attempts = 0, lease_until = 0, error = NULL, updated_at = excluded.updated_at WHERE youtube_jobs.status IN ('failed', 'cancelled', 'uncertain') RETURNING id`)
          .bind(crypto.randomUUID(), ownerId, brandId, postId, account.id, account.channel_id, post.media_url, JSON.stringify(options), options.scheduledAt, now, now).first();
        if (!saved) throw new Error("Este reel ya está programado o publicado en el canal.");
        results.push({ postId });
      } catch (error) {
        results.push({ postId, error: error instanceof Error ? error.message.slice(0, 240) : "No se pudo programar." });
      }
    }
    return Response.json({ results }, { status: results.some(item => !item.error) ? 201 : 400 });
  } catch (error) {
    console.error("Unable to schedule YouTube Shorts", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo programar en YouTube. Intenta de nuevo." }, { status: 503 });
  }
}

export async function DELETE(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  try {
    const { id } = await request.json() as { id?: unknown };
    const db = await youtubeDb();
    const cancelled = await db.prepare("UPDATE youtube_jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'queued' RETURNING id").bind(Date.now(), String(id ?? ""), ownerId).first();
    return cancelled ? Response.json({ cancelled: true }) : Response.json({ error: "Este reel ya se envió a YouTube." }, { status: 409 });
  } catch (error) {
    console.error("Unable to cancel a YouTube Short", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo cancelar." }, { status: 503 });
  }
}
