import { decryptInstagramToken } from "@/lib/meta";
import { ensureFacebookTables } from "@/lib/facebook";
import { ensureYouTube, youtubeAccess, type YouTubeAccount } from "@/lib/youtube";
import { ensureTikTok } from "@/lib/tiktok";
import { env } from "@/lib/runtime";

/**
 * Métricas de lo que Social Studio publicó en cada red.
 * Se guardan en caché (metric_items, metric_accounts) y se renuevan en segundo plano:
 * las APIs de Instagram, Facebook y YouTube son lentas y tienen límites, así que la pestaña lee la caché.
 */

export type MetricChannel = "instagram" | "facebook" | "youtube" | "tiktok";
/** ok: alcance y vistas; basic: solo interacciones; needs_permission: falta reconectar; pending_approval: TikTok aún sin permiso. */
export type InsightsState = "ok" | "basic" | "needs_permission" | "unavailable" | "pending_approval" | "error";

export type MetricValues = {
  permalink?: string | null; views?: number | null; reach?: number | null; likes?: number | null;
  comments?: number | null; shares?: number | null; saves?: number | null; insights: InsightsState; error?: string | null;
};

type Fetcher = typeof fetch;
type GraphError = { message?: string; code?: number; error_subcode?: number };
type GraphBody = Record<string, unknown> & { error?: GraphError };

export const METRICS_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS metric_items (
    owner_id TEXT NOT NULL, channel TEXT NOT NULL, external_id TEXT NOT NULL, post_id TEXT NOT NULL, brand TEXT NOT NULL,
    media_type TEXT NOT NULL, published_at TEXT NOT NULL, permalink TEXT, views INTEGER, reach INTEGER, likes INTEGER,
    comments INTEGER, shares INTEGER, saves INTEGER, insights TEXT NOT NULL DEFAULT 'basic', error TEXT, fetched_at INTEGER NOT NULL,
    PRIMARY KEY(owner_id, channel, external_id))`,
  `CREATE TABLE IF NOT EXISTS metric_accounts (
    owner_id TEXT NOT NULL, channel TEXT NOT NULL, brand TEXT NOT NULL, label TEXT NOT NULL, followers INTEGER,
    insights TEXT NOT NULL DEFAULT 'basic', error TEXT, fetched_at INTEGER NOT NULL, PRIMARY KEY(owner_id, channel, brand))`,
  `CREATE TABLE IF NOT EXISTS metric_runs (
    owner_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER,
    lease_until INTEGER NOT NULL DEFAULT 0, error TEXT, summary TEXT)`,
];

export async function ensureMetrics(db: D1Database) {
  for (const sql of METRICS_TABLES_SQL) await db.prepare(sql).run();
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Ventana que se revisa: lo publicado en los últimos 180 días. */
export const METRICS_WINDOW_DAYS = 180;
export const METRICS_LEASE_MS = 14 * 60_000;
const TIME_BUDGET_MS = 12 * 60_000;

/** Decide si una pieza necesita volver a consultarse: lo reciente cambia rápido, lo viejo casi nada. */
export function metricsDue(publishedAt: string, fetchedAt: number | null | undefined, now: number, manual = false, failed = false) {
  if (!fetchedAt) return true;
  // Lo que falló o esperaba un permiso se reintenta al pedirlo a mano, sin esperar al ciclo normal.
  if (failed && manual && now - fetchedAt >= 10 * 60_000) return true;
  const published = Date.parse(publishedAt);
  const age = Number.isFinite(published) ? now - published : Infinity;
  const since = now - fetchedAt;
  if (age < 14 * DAY) return since >= (manual ? 10 * 60_000 : 3 * HOUR);
  if (age < 60 * DAY) return since >= (manual ? HOUR : 24 * HOUR);
  return since >= 7 * DAY;
}

const toNumber = (value: unknown) => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n) : null;
};

/** Lee el valor de cada métrica de una respuesta de /insights (values[0] o total_value). */
export function parseInsights(body: unknown) {
  const out: Record<string, number> = {};
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  for (const entry of data as Array<{ name?: unknown; values?: Array<{ value?: unknown }>; total_value?: { value?: unknown } }>) {
    if (typeof entry?.name !== "string") continue;
    const raw = entry.total_value?.value ?? entry.values?.[entry.values.length - 1]?.value;
    const value = toNumber(raw);
    if (value !== null) out[entry.name] = value;
  }
  return out;
}

/** El error de Meta dice si falta un permiso, si la métrica no existe o si el acceso venció. */
export function classifyGraphError(error: GraphError | undefined): "permission" | "invalid_metric" | "token" | "missing" | "other" {
  if (!error) return "other";
  const message = String(error.message ?? "").toLowerCase();
  if (error.code === 190 || message.includes("access token")) return "token";
  // Historias vencidas y publicaciones borradas: Meta responde que el objeto "no existe".
  if (error.code === 100 && (error.error_subcode === 33 || message.includes("does not exist"))) return "missing";
  if (error.code === 10 || error.code === 200 || (error.code ?? 0) >= 200 && (error.code ?? 0) < 300 || message.includes("permission")) return "permission";
  if (error.code === 100 && (message.includes("metric") || message.includes("nonexisting field") || message.includes("tried accessing"))) return "invalid_metric";
  return "other";
}

const summaryCount = (field: unknown) => toNumber((field as { summary?: { total_count?: unknown } })?.summary?.total_count);

async function graphGet(fetcher: Fetcher, url: string, token: string): Promise<GraphBody> {
  const response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  let body: GraphBody;
  try { body = await response.json() as GraphBody; } catch { body = {}; }
  if (!response.ok && !body.error) body.error = { message: `HTTP ${response.status}`, code: response.status };
  return body;
}

/**
 * Pide varias métricas de una vez; si Meta rechaza alguna por no existir para ese tipo de pieza,
 * las pide una por una y se queda con las que respondan.
 */
async function insightsWithFallback(fetcher: Fetcher, base: string, metrics: string[], token: string, extra = "") {
  const one = (list: string[]) => graphGet(fetcher, `${base}?metric=${list.join(",")}${extra}`, token);
  const first = await one(metrics);
  if (!first.error) return { values: parseInsights(first), state: "ok" as const };
  const kind = classifyGraphError(first.error);
  if (kind === "permission") return { values: {}, state: "needs_permission" as const, error: first.error.message };
  if (kind === "token") return { values: {}, state: "error" as const, error: first.error.message };
  if (metrics.length === 1) return { values: {}, state: "unavailable" as const, error: first.error.message };
  const values: Record<string, number> = {};
  let ok = false;
  for (const metric of metrics) {
    const body = await one([metric]);
    if (body.error) {
      if (classifyGraphError(body.error) === "permission") return { values, state: "needs_permission" as const, error: body.error.message };
      continue;
    }
    ok = true;
    Object.assign(values, parseInsights(body));
  }
  return ok ? { values, state: "ok" as const } : { values, state: "unavailable" as const, error: first.error.message };
}

function graphVersion() { return env.META_GRAPH_VERSION || "v26.0"; }

/** Instagram: likes y comentarios con el permiso básico; alcance, vistas, guardados y compartidos con el de estadísticas. */
export async function instagramMetrics(mediaId: string, token: string, fetcher: Fetcher = fetch): Promise<MetricValues> {
  const root = `https://graph.instagram.com/${graphVersion()}/${encodeURIComponent(mediaId)}`;
  const base = await graphGet(fetcher, `${root}?fields=like_count,comments_count,permalink,media_product_type`, token);
  if (base.error) return classifyGraphError(base.error) === "missing"
    ? { insights: "unavailable", error: "La publicación ya no está disponible en Instagram." }
    : { insights: "error", error: base.error.message ?? "Instagram no respondió." };
  const story = base.media_product_type === "STORY";
  const result: MetricValues = {
    permalink: typeof base.permalink === "string" ? base.permalink : null,
    likes: toNumber(base.like_count), comments: toNumber(base.comments_count), insights: "basic",
  };
  const insights = await insightsWithFallback(fetcher, `${root}/insights`, story ? ["reach", "views", "shares"] : ["reach", "views", "saved", "shares"], token);
  if (insights.state === "ok") {
    Object.assign(result, { views: insights.values.views ?? null, reach: insights.values.reach ?? null, saves: insights.values.saved ?? null, shares: insights.values.shares ?? null, insights: "ok" });
  } else if (insights.state === "needs_permission") Object.assign(result, { insights: "needs_permission", error: insights.error ?? null });
  else if (story) result.insights = "unavailable";
  return result;
}

/** Facebook: las imágenes se publican como foto y los Reels como video; las métricas viven en la publicación de la Página. */
export async function facebookMetrics(item: { externalId: string; pageId: string; mediaType: string }, token: string, fetcher: Fetcher = fetch): Promise<MetricValues> {
  const graph = `https://graph.facebook.com/${graphVersion()}`;
  if (item.mediaType === "Historia") return { insights: "unavailable" };
  const reel = item.mediaType === "Reel";
  const objectUrl = `${graph}/${encodeURIComponent(item.externalId)}`;
  let object = await graphGet(fetcher, `${objectUrl}?fields=${reel ? "permalink_url,post_id" : "page_story_id,link"}`, token);
  if (object.error && classifyGraphError(object.error) === "invalid_metric") object = await graphGet(fetcher, `${objectUrl}?fields=${reel ? "permalink_url" : "link"}`, token);
  if (object.error) return classifyGraphError(object.error) === "missing"
    ? { insights: "unavailable", error: "La publicación ya no está disponible en Facebook." }
    : { insights: "error", error: object.error.message ?? "Facebook no respondió." };
  const postId = String((reel ? object.post_id : object.page_story_id) || `${item.pageId}_${item.externalId}`);
  const post = await graphGet(fetcher, `${graph}/${encodeURIComponent(postId)}?fields=permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)`, token);
  const result: MetricValues = {
    permalink: typeof post.permalink_url === "string" ? post.permalink_url : typeof object.permalink_url === "string" ? `https://www.facebook.com${String(object.permalink_url).replace(/^https?:\/\/[^/]+/, "")}` : typeof object.link === "string" ? object.link : null,
    insights: "basic",
  };
  const notes: string[] = [];
  if (!post.error) Object.assign(result, { likes: summaryCount(post.reactions), comments: summaryCount(post.comments), shares: toNumber((post.shares as { count?: unknown })?.count) ?? 0 });
  else notes.push(`Publicación ${postId}: ${post.error.message ?? "sin respuesta"}`);
  if (post.error && !reel) {
    const photo = await graphGet(fetcher, `${objectUrl}?fields=likes.summary(total_count).limit(0),comments.summary(total_count).limit(0)`, token);
    if (!photo.error) Object.assign(result, { likes: summaryCount(photo.likes), comments: summaryCount(photo.comments) });
  } else if (post.error && reel) {
    const video = await graphGet(fetcher, `${objectUrl}?fields=likes.summary(total_count).limit(0),comments.summary(total_count).limit(0)`, token);
    if (!video.error) Object.assign(result, { likes: summaryCount(video.likes), comments: summaryCount(video.comments) });
  }
  const insights = await insightsWithFallback(fetcher, `${graph}/${encodeURIComponent(postId)}/insights`, ["post_media_view", "post_total_media_view_unique"], token, "&period=lifetime");
  if (insights.state === "needs_permission") return { ...result, insights: "needs_permission", error: insights.error ?? null };
  const values: Record<string, number> = insights.values;
  const views = values.post_media_view, reach = values.post_total_media_view_unique;
  if (insights.state === "ok" && (views !== undefined || reach !== undefined)) Object.assign(result, { views: views ?? null, reach: reach ?? null, insights: "ok" });
  else notes.push(`Estadísticas: ${insights.error ?? "sin datos"}`);
  if (reel) {
    const plays = await insightsWithFallback(fetcher, `${objectUrl}/video_insights`, ["blue_reels_play_count"], token);
    if (plays.state === "needs_permission") return { ...result, insights: "needs_permission", error: plays.error ?? null };
    if (plays.state === "ok" && plays.values.blue_reels_play_count !== undefined) Object.assign(result, { views: plays.values.blue_reels_play_count, insights: "ok" });
    else notes.push(`Reproducciones: ${plays.error ?? "sin datos"}`);
  }
  if (result.insights !== "ok" && notes.length) result.error = notes.join(" · ").slice(0, 300);
  return result;
}

/** YouTube: estadísticas públicas de hasta 50 videos por consulta. */
export async function youtubeMetrics(videoIds: string[], token: string, fetcher: Fetcher = fetch) {
  const out = new Map<string, MetricValues>();
  for (let i = 0; i < videoIds.length; i += 50) {
    const ids = videoIds.slice(i, i + 50);
    const response = await fetcher(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids.map(encodeURIComponent).join(",")}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    const body = await response.json().catch(() => ({})) as { items?: Array<{ id: string; statistics?: Record<string, string> }>; error?: { message?: string } };
    if (!response.ok) { for (const id of ids) out.set(id, { insights: "error", error: body.error?.message ?? "YouTube no respondió." }); continue; }
    const found = new Set<string>();
    for (const video of body.items ?? []) {
      found.add(video.id);
      out.set(video.id, { permalink: `https://www.youtube.com/shorts/${video.id}`, views: toNumber(video.statistics?.viewCount), likes: toNumber(video.statistics?.likeCount), comments: toNumber(video.statistics?.commentCount), insights: "ok" });
    }
    for (const id of ids) if (!found.has(id)) out.set(id, { insights: "unavailable", error: "YouTube ya no muestra este video." });
  }
  return out;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, deadline: number) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && Date.now() < deadline) {
      const item = items[next++];
      try { await fn(item); } catch (error) { console.error("Métrica no consultada", error instanceof Error ? error.message : error); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

type ItemRow = { post_id: string; external_id: string; brand: string; media_type: string; published_at: string; fetched_at: number | null; last_insights?: string | null };
type Saved = ItemRow & MetricValues & { channel: MetricChannel };

const ITEM_UPSERT = `INSERT INTO metric_items (owner_id, channel, external_id, post_id, brand, media_type, published_at, permalink, views, reach, likes, comments, shares, saves, insights, error, fetched_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(owner_id, channel, external_id) DO UPDATE SET post_id = excluded.post_id, brand = excluded.brand, media_type = excluded.media_type,
    published_at = excluded.published_at, permalink = COALESCE(excluded.permalink, metric_items.permalink),
    views = COALESCE(excluded.views, metric_items.views), reach = COALESCE(excluded.reach, metric_items.reach),
    likes = COALESCE(excluded.likes, metric_items.likes), comments = COALESCE(excluded.comments, metric_items.comments),
    shares = COALESCE(excluded.shares, metric_items.shares), saves = COALESCE(excluded.saves, metric_items.saves),
    insights = CASE WHEN excluded.insights = 'error' AND metric_items.insights = 'ok' THEN 'ok' ELSE excluded.insights END,
    error = excluded.error, fetched_at = excluded.fetched_at`;

async function saveItems(db: D1Database, ownerId: string, rows: Saved[]) {
  const now = Date.now();
  for (let i = 0; i < rows.length; i += 40) {
    await db.batch(rows.slice(i, i + 40).map(row => db.prepare(ITEM_UPSERT).bind(
      ownerId, row.channel, row.external_id, row.post_id, row.brand, row.media_type, row.published_at || "",
      row.permalink ?? null, row.views ?? null, row.reach ?? null, row.likes ?? null, row.comments ?? null, row.shares ?? null, row.saves ?? null,
      row.insights, row.error ? String(row.error).slice(0, 300) : null, now)));
  }
}

type AccountRow = { channel: MetricChannel; brand: string; label: string; followers: number | null; insights: InsightsState; error?: string | null };
async function saveAccounts(db: D1Database, ownerId: string, rows: AccountRow[]) {
  const now = Date.now();
  if (!rows.length) return;
  await db.batch(rows.map(row => db.prepare(`INSERT INTO metric_accounts (owner_id, channel, brand, label, followers, insights, error, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, channel, brand) DO UPDATE SET label = excluded.label, followers = COALESCE(excluded.followers, metric_accounts.followers),
    insights = excluded.insights, error = excluded.error, fetched_at = excluded.fetched_at`)
    .bind(ownerId, row.channel, row.brand, row.label, row.followers, row.insights, row.error ? String(row.error).slice(0, 300) : null, now)));
}

/** Estado de permisos de una cuenta a partir de sus piezas: basta una con permiso faltante para pedir reconexión. */
export function accountInsightsState(states: InsightsState[], fallback: InsightsState): InsightsState {
  if (states.includes("needs_permission")) return "needs_permission";
  if (states.includes("ok")) return "ok";
  return fallback;
}

/** Último estado guardado de las piezas de una cuenta (sin historias, que no dan estadísticas en Facebook). */
async function storedInsights(db: D1Database, ownerId: string, channel: MetricChannel, brand: string): Promise<InsightsState | null> {
  const row = await db.prepare(`SELECT insights FROM metric_items WHERE owner_id = ? AND channel = ? AND brand = ? AND insights IN ('ok', 'needs_permission')
    ORDER BY fetched_at DESC LIMIT 1`).bind(ownerId, channel, brand).first<{ insights: InsightsState }>();
  return row?.insights ?? null;
}

/** Renueva la caché de un dueño. Devuelve un resumen para el registro de la ejecución. */
export async function refreshMetrics(db: D1Database, ownerId: string, options: { manual?: boolean; fetcher?: Fetcher; now?: number } = {}) {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now();
  const deadline = Date.now() + TIME_BUDGET_MS;
  const since = new Date(now - METRICS_WINDOW_DAYS * DAY).toISOString();
  await Promise.all([ensureMetrics(db), ensureFacebookTables(db), ensureYouTube(db), ensureTikTok(db)]);
  const summary: Record<string, number> = { instagram: 0, facebook: 0, youtube: 0, tiktok: 0, errors: 0 };
  const accounts: AccountRow[] = [];

  // Instagram
  const igItems = await db.prepare(`SELECT j.post_id, j.published_media_id AS external_id, p.brand, p.media_type, COALESCE(p.scheduled_at, '') AS published_at, m.fetched_at, m.insights AS last_insights
    FROM instagram_publish_jobs j JOIN posts p ON p.id = j.post_id
    LEFT JOIN metric_items m ON m.owner_id = p.owner_id AND m.channel = 'instagram' AND m.external_id = j.published_media_id
    WHERE p.owner_id = ? AND j.status = 'published' AND j.published_media_id IS NOT NULL AND p.scheduled_at >= ?`)
    .bind(ownerId, since).all<ItemRow>();
  const igAccounts = await db.prepare("SELECT brand, username, encrypted_token FROM instagram_accounts WHERE owner_id = ?").bind(ownerId).all<{ brand: string; username: string; encrypted_token: string }>();
  const igTokens = new Map<string, string>();
  for (const account of igAccounts.results ?? []) {
    try { igTokens.set(account.brand, await decryptInstagramToken(account.encrypted_token)); } catch { /* cuenta sin acceso legible */ }
  }
  const igSaved: Saved[] = [];
  const igStates = new Map<string, InsightsState[]>();
  const igDue = (igItems.results ?? []).filter(row => metricsDue(row.published_at, row.fetched_at, now, options.manual, row.last_insights === "error" || row.last_insights === "needs_permission"));
  await mapLimit(igDue, 4, async row => {
    const token = igTokens.get(row.brand);
    const values = token ? await instagramMetrics(row.external_id, token, fetcher) : { insights: "error" as const, error: "La cuenta de Instagram de esta marca no está conectada." };
    igSaved.push({ ...row, ...values, channel: "instagram" });
    igStates.set(row.brand, [...(igStates.get(row.brand) ?? []), values.insights]);
  }, deadline);
  await saveItems(db, ownerId, igSaved);
  summary.instagram = igSaved.length;
  for (const account of igAccounts.results ?? []) {
    const token = igTokens.get(account.brand);
    if (!token) { accounts.push({ channel: "instagram", brand: account.brand, label: `@${account.username}`, followers: null, insights: "error", error: "No se pudo leer el acceso." }); continue; }
    const profile = await graphGet(fetcher, `https://graph.instagram.com/${graphVersion()}/me?fields=followers_count,username`, token);
    let state = accountInsightsState(igStates.get(account.brand) ?? [], "basic");
    if (state === "basic" && !profile.error) {
      // Sin piezas nuevas que revisar: una consulta mínima a las estadísticas de la cuenta dice si ya tiene el permiso.
      const probe = await graphGet(fetcher, `https://graph.instagram.com/${graphVersion()}/me/insights?metric=reach&period=day`, token);
      state = !probe.error ? "ok" : classifyGraphError(probe.error) === "permission" ? "needs_permission" : "basic";
    }
    accounts.push({ channel: "instagram", brand: account.brand, label: `@${typeof profile.username === "string" ? profile.username : account.username}`,
      followers: toNumber(profile.followers_count), insights: profile.error && classifyGraphError(profile.error) === "token" ? "error" : state, error: profile.error?.message ?? null });
  }

  // Facebook
  const fbItems = await db.prepare(`SELECT j.post_id, j.facebook_media_id AS external_id, p.brand, p.media_type, COALESCE(p.scheduled_at, '') AS published_at, m.fetched_at, m.insights AS last_insights
    FROM instagram_publish_jobs j JOIN posts p ON p.id = j.post_id
    LEFT JOIN metric_items m ON m.owner_id = p.owner_id AND m.channel = 'facebook' AND m.external_id = j.facebook_media_id
    WHERE p.owner_id = ? AND j.facebook_status = 'published' AND j.facebook_media_id IS NOT NULL AND p.scheduled_at >= ?`)
    .bind(ownerId, since).all<ItemRow>();
  const pages = await db.prepare("SELECT brand, page_id, page_name, encrypted_page_token FROM facebook_accounts WHERE owner_id = ?").bind(ownerId).all<{ brand: string; page_id: string; page_name: string; encrypted_page_token: string }>();
  const pageByBrand = new Map<string, { pageId: string; token: string }>();
  for (const page of pages.results ?? []) {
    try { pageByBrand.set(page.brand, { pageId: page.page_id, token: await decryptInstagramToken(page.encrypted_page_token) }); } catch { /* página sin acceso legible */ }
  }
  const fbSaved: Saved[] = [];
  const fbStates = new Map<string, InsightsState[]>();
  const fbDue = (fbItems.results ?? []).filter(row => metricsDue(row.published_at, row.fetched_at, now, options.manual, row.last_insights === "error" || row.last_insights === "needs_permission"));
  await mapLimit(fbDue, 4, async row => {
    const page = pageByBrand.get(row.brand);
    const values = page ? await facebookMetrics({ externalId: row.external_id, pageId: page.pageId, mediaType: row.media_type }, page.token, fetcher)
      : { insights: "error" as const, error: "La Página de Facebook de esta marca no está vinculada." };
    fbSaved.push({ ...row, ...values, channel: "facebook" });
    if (row.media_type !== "Historia") fbStates.set(row.brand, [...(fbStates.get(row.brand) ?? []), values.insights]);
  }, deadline);
  await saveItems(db, ownerId, fbSaved);
  summary.facebook = fbSaved.length;
  for (const page of pages.results ?? []) {
    const access = pageByBrand.get(page.brand);
    if (!access) { accounts.push({ channel: "facebook", brand: page.brand, label: page.page_name, followers: null, insights: "error", error: "No se pudo leer el acceso." }); continue; }
    const profile = await graphGet(fetcher, `https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(page.page_id)}?fields=followers_count,name`, access.token);
    let state = accountInsightsState(fbStates.get(page.brand) ?? [], "basic");
    // La consulta general de la Página puede pasar sin read_insights; las piezas guardadas dicen la verdad.
    if (state === "basic") state = await storedInsights(db, ownerId, "facebook", page.brand) ?? "basic";
    if (state === "basic" && !profile.error) {
      const probe = await graphGet(fetcher, `https://graph.facebook.com/${graphVersion()}/${encodeURIComponent(page.page_id)}/insights?metric=page_total_media_view_unique&period=day`, access.token);
      state = !probe.error ? "ok" : classifyGraphError(probe.error) === "permission" ? "needs_permission" : "basic";
    }
    accounts.push({ channel: "facebook", brand: page.brand, label: typeof profile.name === "string" ? profile.name : page.page_name,
      followers: toNumber(profile.followers_count), insights: profile.error && classifyGraphError(profile.error) === "token" ? "error" : state, error: profile.error?.message ?? null });
  }

  // YouTube
  const ytItems = await db.prepare(`SELECT y.post_id, y.video_id AS external_id, b.name AS brand, p.media_type, y.scheduled_at AS published_at, y.account_id, m.fetched_at, m.insights AS last_insights
    FROM youtube_jobs y JOIN brand_registry b ON b.id = y.brand_id AND b.owner_id = y.owner_id JOIN posts p ON p.id = y.post_id
    LEFT JOIN metric_items m ON m.owner_id = y.owner_id AND m.channel = 'youtube' AND m.external_id = y.video_id
    WHERE y.owner_id = ? AND y.status = 'published' AND y.video_id IS NOT NULL AND y.scheduled_at >= ?`)
    .bind(ownerId, since).all<ItemRow & { account_id: string }>();
  const channels = await db.prepare(`SELECT a.*, b.name AS brand FROM youtube_accounts a JOIN brand_registry b ON b.id = a.brand_id AND b.owner_id = a.owner_id
    WHERE a.owner_id = ? AND a.active = 1`).bind(ownerId).all<YouTubeAccount & { brand: string; channel_id: string; title: string }>();
  const ytSaved: Saved[] = [];
  for (const account of channels.results ?? []) {
    if (Date.now() > deadline) break;
    let token: string;
    try { token = await youtubeAccess(db, account); } catch (error) {
      accounts.push({ channel: "youtube", brand: account.brand, label: account.title, followers: null, insights: "error", error: error instanceof Error ? error.message : "Sin acceso." });
      continue;
    }
    const due = (ytItems.results ?? []).filter(row => row.account_id === account.id && metricsDue(row.published_at, row.fetched_at, now, options.manual, row.last_insights === "error" || row.last_insights === "needs_permission"));
    if (due.length) {
      const stats = await youtubeMetrics(due.map(row => row.external_id), token, fetcher);
      for (const row of due) ytSaved.push({ ...row, ...(stats.get(row.external_id) ?? { insights: "error", error: "Sin respuesta." }), channel: "youtube" });
    }
    const response = await fetcher(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(account.channel_id)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    const body = await response.json().catch(() => ({})) as { items?: Array<{ statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }> };
    const stats = body.items?.[0]?.statistics;
    accounts.push({ channel: "youtube", brand: account.brand, label: account.title, followers: stats && !stats.hiddenSubscriberCount ? toNumber(stats.subscriberCount) : null, insights: "ok" });
  }
  await saveItems(db, ownerId, ytSaved);
  summary.youtube = ytSaved.length;

  // TikTok: se cuentan las publicaciones; las estadísticas esperan el permiso video.list.
  const ttItems = await db.prepare(`SELECT t.post_id, COALESCE(t.publish_id, t.id) AS external_id, b.name AS brand, p.media_type, t.scheduled_at AS published_at, m.fetched_at, m.insights AS last_insights
    FROM tiktok_jobs t JOIN brand_registry b ON b.id = t.brand_id AND b.owner_id = t.owner_id JOIN posts p ON p.id = t.post_id
    LEFT JOIN metric_items m ON m.owner_id = t.owner_id AND m.channel = 'tiktok' AND m.external_id = COALESCE(t.publish_id, t.id)
    WHERE t.owner_id = ? AND t.status = 'published' AND t.scheduled_at >= ?`).bind(ownerId, since).all<ItemRow>();
  const ttSaved: Saved[] = (ttItems.results ?? []).filter(row => !row.fetched_at).map(row => ({ ...row, insights: "pending_approval", channel: "tiktok" }));
  await saveItems(db, ownerId, ttSaved);
  summary.tiktok = ttSaved.length;
  const ttAccounts = await db.prepare(`SELECT b.name AS brand, t.nickname FROM tiktok_accounts t JOIN brand_registry b ON b.id = t.brand_id AND b.owner_id = t.owner_id
    WHERE t.owner_id = ? AND t.active = 1`).bind(ownerId).all<{ brand: string; nickname: string }>();
  for (const account of ttAccounts.results ?? []) accounts.push({ channel: "tiktok", brand: account.brand, label: account.nickname, followers: null, insights: "pending_approval" });

  await saveAccounts(db, ownerId, accounts);
  summary.errors = [...igSaved, ...fbSaved, ...ytSaved].filter(row => row.insights === "error").length;
  summary.partial = Date.now() > deadline ? 1 : 0;
  return summary;
}

/** Reserva la actualización de un dueño; dos clics seguidos no lanzan dos actualizaciones. */
export async function claimMetricsRun(db: D1Database, ownerId: string, now = Date.now()) {
  await ensureMetrics(db);
  const runId = crypto.randomUUID();
  const row = await db.prepare(`INSERT INTO metric_runs (owner_id, run_id, status, started_at, lease_until) VALUES (?, ?, 'running', ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET run_id = excluded.run_id, status = 'running', started_at = excluded.started_at, finished_at = NULL,
      lease_until = excluded.lease_until, error = NULL WHERE metric_runs.lease_until <= ? RETURNING run_id`)
    .bind(ownerId, runId, now, now + METRICS_LEASE_MS, now).first<{ run_id: string }>();
  return row?.run_id ?? null;
}

export async function finishMetricsRun(db: D1Database, ownerId: string, runId: string, outcome: { summary?: Record<string, number>; error?: string }) {
  await db.prepare(`UPDATE metric_runs SET status = ?, finished_at = ?, lease_until = 0, error = ?, summary = ? WHERE owner_id = ? AND run_id = ?`)
    .bind(outcome.error ? "failed" : "done", Date.now(), outcome.error ?? null, outcome.summary ? JSON.stringify(outcome.summary) : null, ownerId, runId).run();
}

export async function releaseMetricsRun(db: D1Database, ownerId: string, runId: string, error: string) {
  await finishMetricsRun(db, ownerId, runId, { error });
}

/** Corre la actualización ya reservada (o la reserva si viene del programador diario). */
export async function runMetrics(db: D1Database, ownerId: string, runId: string | null, manual: boolean) {
  const id = runId ?? await claimMetricsRun(db, ownerId);
  if (!id) return;
  try {
    const summary = await refreshMetrics(db, ownerId, { manual });
    await finishMetricsRun(db, ownerId, id, { summary });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudieron actualizar las métricas.";
    console.error("Actualización de métricas fallida", message);
    await finishMetricsRun(db, ownerId, id, { error: message.slice(0, 300) });
  }
}
