import { env } from "@/lib/runtime";
import { decryptInstagramToken, encryptInstagramToken } from "@/lib/meta";
import { ensureYouTube, readYouTubeError, youtubeAccess, youtubeApi, youtubeMissing, YouTubeRejected, type YouTubeAccount } from "./youtube";
import { rejectionMessage, videoResource, type YouTubePostOptions } from "./youtube-policy";

type Job = {
  id: string; owner_id: string; brand_id: string; post_id: string; account_id: string; channel_id: string; media_url: string; options: string;
  scheduled_at: string; status: string; upload_url: string | null; video_id: string | null; attempts: number; updated_at: number;
};
type VideoStatus = { uploadStatus?: string; privacyStatus?: string; failureReason?: string; rejectionReason?: string };

const MINUTE = 60_000;
const LEASE = 10 * MINUTE;
const MAX_ATTEMPTS = 6;
const UNCONFIRMED = "No pudimos confirmar la subida. Revisa en YouTube Studio si el video ya está antes de programarlo otra vez.";
const UNVERIFIED = "YouTube recibió el video, pero no confirmó que esté publicado. Revísalo en YouTube Studio.";

/** Envía los Shorts cuya hora llegó y confirma los que YouTube sigue procesando. */
export async function processDueYouTubePublications(db: D1Database) {
  if (youtubeMissing().length || !env.BUCKET) return;
  await ensureYouTube(db);
  const now = Date.now();
  const due = await db.prepare(`SELECT id FROM youtube_jobs WHERE lease_until <= ?
    AND ((status = 'queued' AND scheduled_at <= ?) OR status IN ('uploading', 'processing')) ORDER BY scheduled_at LIMIT 5`)
    .bind(now, new Date(now).toISOString()).all<{ id: string }>();
  for (const { id } of due.results ?? []) {
    // Cada pieza se reserva por separado: dos ejecuciones simultáneas nunca suben el mismo video.
    const job = await db.prepare(`UPDATE youtube_jobs SET lease_until = ?, attempts = attempts + CASE WHEN status = 'processing' THEN 0 ELSE 1 END,
      status = CASE WHEN status = 'queued' THEN 'uploading' ELSE status END
      WHERE id = ? AND lease_until <= ? AND status IN ('queued', 'uploading', 'processing') RETURNING *`).bind(Date.now() + LEASE, id, Date.now()).first<Job>();
    if (!job) continue;
    try {
      const account = await db.prepare(`SELECT a.* FROM youtube_accounts a JOIN brand_registry b ON b.id = a.brand_id AND b.owner_id = a.owner_id
        WHERE a.id = ? AND a.owner_id = ? AND a.channel_id = ? AND a.active = 1 AND b.active = 1`).bind(job.account_id, job.owner_id, job.channel_id).first<YouTubeAccount>();
      if (!account) throw new YouTubeRejected("El canal o la marca se desconectó antes de publicar.");
      const token = await youtubeAccess(db, account);
      if (job.status === "processing") await confirm(db, job, token);
      else await upload(db, job, token);
    } catch (error) {
      await recordFailure(db, job, error);
    }
  }
}

async function settle(db: D1Database, job: Job, status: string, error: string | null) {
  await db.prepare("UPDATE youtube_jobs SET status = ?, error = ?, upload_url = NULL, lease_until = 0, updated_at = ? WHERE id = ? AND status IN ('uploading', 'processing')")
    .bind(status, error, Date.now(), job.id).run();
}

async function recordFailure(db: D1Database, job: Job, error: unknown) {
  const message = (error instanceof Error ? error.message : "No se pudo publicar en YouTube.").slice(0, 240);
  if (job.status === "processing") {
    // El video ya está en YouTube: solo falta confirmarlo, así que se vuelve a consultar más tarde.
    if (Date.now() - job.updated_at > 24 * 60 * MINUTE) return settle(db, job, "uncertain", UNVERIFIED);
    await db.prepare("UPDATE youtube_jobs SET error = ?, lease_until = ? WHERE id = ? AND status = 'processing'").bind(message, Date.now() + 15 * MINUTE, job.id).run();
    return;
  }
  if (error instanceof YouTubeRejected) return settle(db, job, "failed", message);
  const started = await db.prepare("SELECT upload_url FROM youtube_jobs WHERE id = ?").bind(job.id).first<{ upload_url: string | null }>();
  if (job.attempts >= MAX_ATTEMPTS) return settle(db, job, started?.upload_url ? "uncertain" : "failed", started?.upload_url ? UNCONFIRMED : message);
  // Corte de red o falla temporal: la sesión guardada permite saber qué llegó y seguir desde ahí.
  await db.prepare("UPDATE youtube_jobs SET error = ?, lease_until = ? WHERE id = ? AND status = 'uploading'").bind("Falla temporal al subir. Se reintenta solo.", Date.now() + job.attempts * 2 * MINUTE, job.id).run();
}

async function readVideo(job: Job) {
  const mediaId = job.media_url.match(/^\/api\/media\/([a-f0-9-]{36})$/i)?.[1];
  const object = mediaId ? await env.BUCKET!.get(`media/${mediaId}`) : null;
  if (!object || object.customMetadata?.ownerId !== job.owner_id || object.httpMetadata?.contentType !== "video/mp4") throw new YouTubeRejected("El archivo original del reel ya no está disponible.");
  return new Uint8Array(await object.arrayBuffer());
}

async function upload(db: D1Database, job: Job, token: string) {
  const headers = { Authorization: `Bearer ${token}` };
  let session = job.upload_url ? await decryptInstagramToken(job.upload_url) : "";
  if (!session) {
    if (Date.parse(job.scheduled_at) < Date.now() - 24 * 60 * MINUTE) throw new YouTubeRejected("La fecha pasó hace más de un día. Revisa el reel y prográmalo de nuevo.");
    const source = await db.prepare(`SELECT p.id FROM posts p JOIN brand_registry b ON b.owner_id = p.owner_id AND b.name = p.brand
      WHERE p.id = ? AND p.owner_id = ? AND p.media_url = ? AND p.media_type = 'Reel' AND b.id = ?`).bind(job.post_id, job.owner_id, job.media_url, job.brand_id).first();
    if (!source) throw new YouTubeRejected("El reel original se cambió o se eliminó. Revísalo antes de publicarlo.");
  }
  const video = await readVideo(job);
  let offset = 0;
  if (session) {
    const check = await fetch(session, { method: "PUT", signal: AbortSignal.timeout(30_000), redirect: "manual", headers: { ...headers, "content-range": `bytes */${video.length}` } });
    if (check.ok) return accepted(db, job, await check.json() as { id?: string });
    if (check.status === 404 || check.status === 410) return settle(db, job, "uncertain", UNCONFIRMED);
    if (check.status !== 308) throw await readYouTubeError(check);
    offset = Number(check.headers.get("range")?.match(/-(\d+)$/)?.[1] ?? -1) + 1;
  } else {
    const start = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST", signal: AbortSignal.timeout(30_000),
      headers: { ...headers, "content-type": "application/json; charset=UTF-8", "x-upload-content-length": String(video.length), "x-upload-content-type": "video/mp4" },
      body: JSON.stringify(videoResource(JSON.parse(job.options) as YouTubePostOptions)),
    });
    if (!start.ok) throw await readYouTubeError(start);
    session = start.headers.get("location") ?? "";
    if (!/^https:\/\/[a-z0-9.-]+\.googleapis\.com\//i.test(session)) throw new Error("YouTube no abrió la sesión de subida.");
    // Se guarda antes de enviar el video: si algo se corta, el siguiente intento continúa esta misma subida.
    await db.prepare("UPDATE youtube_jobs SET upload_url = ?, updated_at = ? WHERE id = ?").bind(await encryptInstagramToken(session), Date.now(), job.id).run();
  }
  const response = await fetch(session, {
    method: "PUT", signal: AbortSignal.timeout(6 * MINUTE), redirect: "manual",
    headers: { ...headers, "content-type": "video/mp4", ...(offset ? { "content-range": `bytes ${offset}-${video.length - 1}/${video.length}` } : {}) },
    body: new Blob([video.subarray(offset)]),
  });
  if (response.status === 308) throw new Error("La subida quedó incompleta.");
  if (!response.ok) throw await readYouTubeError(response);
  return accepted(db, job, await response.json() as { id?: string });
}

async function accepted(db: D1Database, job: Job, video: { id?: string }) {
  if (!video.id) throw new Error("YouTube no devolvió el identificador del video.");
  await db.prepare("UPDATE youtube_jobs SET status = 'processing', video_id = ?, upload_url = NULL, error = NULL, lease_until = ?, updated_at = ? WHERE id = ?")
    .bind(video.id, Date.now() + MINUTE / 2, Date.now(), job.id).run();
}

async function confirm(db: D1Database, job: Job, token: string) {
  const { items } = await youtubeApi<{ items?: Array<{ status?: VideoStatus }> }>(`videos?part=status&id=${encodeURIComponent(job.video_id ?? "")}`, token);
  const status = items?.[0]?.status;
  const waited = Date.now() - job.updated_at;
  if (status?.uploadStatus === "processed") {
    const wanted = (JSON.parse(job.options) as YouTubePostOptions).privacy;
    const restricted = wanted !== "private" && status.privacyStatus === "private";
    return settle(db, job, "published", restricted ? "YouTube lo dejó en privado. Revisa el motivo en YouTube Studio." : null);
  }
  if (status?.uploadStatus === "failed" || status?.uploadStatus === "rejected") return settle(db, job, "failed", rejectionMessage(status.rejectionReason ?? status.failureReason));
  if (waited > 24 * 60 * MINUTE || (!status && waited > 60 * MINUTE)) return settle(db, job, "uncertain", UNVERIFIED);
  await db.prepare("UPDATE youtube_jobs SET lease_until = ? WHERE id = ? AND status = 'processing'").bind(Date.now() + (waited > 30 * MINUTE ? 15 * MINUTE : MINUTE / 2), job.id).run();
}
