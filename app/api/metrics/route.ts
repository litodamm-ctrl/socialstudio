import { env } from "@/lib/runtime";
import { ensureMetrics, METRICS_WINDOW_DAYS } from "@/lib/metrics";

const DAY = 86_400_000;

/** Lee la caché de métricas: piezas publicadas, cuentas y estado de la última actualización. */
export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "El calendario no está disponible." }, { status: 503 });
  try {
    await ensureMetrics(env.DB);
    const since = new Date(Date.now() - METRICS_WINDOW_DAYS * DAY).toISOString();
    const [items, accounts, run] = await Promise.all([
      env.DB.prepare(`SELECT m.channel, m.external_id AS externalId, m.post_id AS postId, m.brand, m.media_type AS mediaType, m.published_at AS publishedAt,
          m.permalink, m.views, m.reach, m.likes, m.comments, m.shares, m.saves, m.insights, m.error, m.fetched_at AS fetchedAt,
          substr(p.caption, 1, 160) AS caption, p.media_url AS mediaUrl
        FROM metric_items m LEFT JOIN posts p ON p.id = m.post_id AND p.owner_id = m.owner_id
        WHERE m.owner_id = ? AND m.published_at >= ? ORDER BY m.published_at DESC LIMIT 3000`).bind(ownerId, since).all(),
      env.DB.prepare(`SELECT channel, brand, label, followers, insights, error, fetched_at AS fetchedAt FROM metric_accounts WHERE owner_id = ? ORDER BY brand, channel`).bind(ownerId).all(),
      env.DB.prepare("SELECT status, started_at AS startedAt, finished_at AS finishedAt, lease_until AS leaseUntil, error, summary FROM metric_runs WHERE owner_id = ?").bind(ownerId)
        .first<{ status: string; startedAt: number; finishedAt: number | null; leaseUntil: number; error: string | null; summary: string | null }>(),
    ]);
    const running = run?.status === "running" && run.leaseUntil > Date.now();
    return Response.json({
      items: items.results ?? [], accounts: accounts.results ?? [], windowDays: METRICS_WINDOW_DAYS,
      run: run ? { status: running ? "running" : run.status === "running" ? "failed" : run.status, startedAt: run.startedAt, finishedAt: run.finishedAt,
        error: run.status === "running" && !running ? "La actualización anterior no terminó." : run.error, summary: run.summary ? JSON.parse(run.summary) : null } : null,
    }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    console.error("No se pudieron leer las métricas", error instanceof Error ? error.message : error);
    return Response.json({ error: "No se pudieron leer las métricas." }, { status: 503 });
  }
}
