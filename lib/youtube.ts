import { env } from "@/lib/runtime";
import { decryptInstagramToken, encryptInstagramToken } from "@/lib/meta";
import { youtubeErrorMessage } from "./youtube-policy";

export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];
export const youtubeOrigin = () => new URL(process.env.SITE_ORIGIN || "https://socialstudioig.netlify.app").origin;
export const youtubeCallback = () => `${youtubeOrigin()}/api/youtube/callback`;
export function youtubeMissing() {
  return ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "INSTAGRAM_TOKEN_ENCRYPTION_KEY", "SITE_ORIGIN"].filter(key => !process.env[key]);
}

export type YouTubeAccount = {
  id: string; owner_id: string; brand_id: string; channel_id: string; title: string;
  encrypted_access: string; encrypted_refresh: string; access_expires: number; refresh_expires: number | null; active: number;
};

export async function ensureYouTube(db: D1Database) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS youtube_accounts (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, brand_id TEXT NOT NULL, channel_id TEXT NOT NULL, title TEXT NOT NULL,
      encrypted_access TEXT NOT NULL, encrypted_refresh TEXT NOT NULL, access_expires INTEGER NOT NULL, refresh_expires INTEGER,
      active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, UNIQUE(owner_id, brand_id), UNIQUE(owner_id, channel_id))`),
    db.prepare("CREATE TABLE IF NOT EXISTS youtube_oauth_states (state TEXT PRIMARY KEY, owner_id TEXT NOT NULL, brand_id TEXT NOT NULL, expires_at INTEGER NOT NULL)"),
    db.prepare(`CREATE TABLE IF NOT EXISTS youtube_jobs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, brand_id TEXT NOT NULL, post_id TEXT NOT NULL, account_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      media_url TEXT NOT NULL, options TEXT NOT NULL, scheduled_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', upload_url TEXT, video_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(owner_id, post_id, channel_id))`),
  ]);
}
export async function youtubeDb() {
  if (!env.DB) throw new Error("El calendario no está disponible.");
  await ensureYouTube(env.DB);
  return env.DB;
}

/** Respuesta definitiva de YouTube: repetir la misma petición no cambiaría el resultado. */
export class YouTubeRejected extends Error {}

export async function readYouTubeError(response: Response): Promise<Error> {
  const data = await response.json().catch(() => null) as { error?: { errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> } } | null;
  const reason = data?.error?.details?.find(item => item.reason === "SERVICE_DISABLED")?.reason ?? data?.error?.errors?.[0]?.reason ?? (response.status === 401 ? "authError" : "");
  const message = youtubeErrorMessage(reason);
  return response.status >= 500 || response.status === 429 ? new Error(message) : new YouTubeRejected(message);
}

type GoogleToken = { access_token?: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number; scope?: string; error?: string };
export async function requestGoogleToken(params: Record<string, string>): Promise<GoogleToken & { access_token: string; expires_in: number }> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID || "", client_secret: process.env.GOOGLE_CLIENT_SECRET || "", ...params }),
  });
  const token = await response.json().catch(() => ({})) as GoogleToken;
  if (token.error === "invalid_grant") throw new YouTubeRejected("La conexión con YouTube venció. Reconecta el canal.");
  if (!response.ok || !token.access_token || !(Number(token.expires_in) > 0)) throw new Error("Google no respondió al renovar el acceso a YouTube.");
  return token as GoogleToken & { access_token: string; expires_in: number };
}

export async function youtubeAccess(db: D1Database, account: YouTubeAccount) {
  if (account.access_expires > Date.now() + 120_000) return decryptInstagramToken(account.encrypted_access);
  const token = await requestGoogleToken({ grant_type: "refresh_token", refresh_token: await decryptInstagramToken(account.encrypted_refresh) });
  await db.prepare("UPDATE youtube_accounts SET encrypted_access = ?, access_expires = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND active = 1")
    .bind(await encryptInstagramToken(token.access_token), Date.now() + token.expires_in * 1000, Date.now(), account.id, account.owner_id).run();
  return token.access_token;
}

export async function youtubeApi<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`https://www.googleapis.com/youtube/v3/${path}`, { signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw await readYouTubeError(response);
  return response.json() as Promise<T>;
}

export async function youtubeAccount(db: D1Database, ownerId: string, brandId: string) {
  return db.prepare("SELECT * FROM youtube_accounts WHERE owner_id = ? AND brand_id = ? AND active = 1").bind(ownerId, brandId).first<YouTubeAccount>();
}
