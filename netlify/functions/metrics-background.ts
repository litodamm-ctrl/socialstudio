import { env } from "../../lib/runtime";
import { ensureMetrics, runMetrics } from "../../lib/metrics";

/** Renueva la caché de métricas. Con ownerId viene de un clic en la app; sin él es la revisión diaria de todos los dueños. */
const metricsBackground = async (request: Request) => {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return;
  if (!env.DB) throw new Error("Configura Cloudflare D1.");
  await ensureMetrics(env.DB);
  const body = await request.json().catch(() => ({})) as { ownerId?: unknown; runId?: unknown };
  if (typeof body.ownerId === "string" && typeof body.runId === "string") {
    await runMetrics(env.DB, body.ownerId, body.runId, true);
    return;
  }
  const owners = await env.DB.prepare("SELECT DISTINCT owner_id FROM brand_registry WHERE active = 1").all<{ owner_id: string }>();
  for (const { owner_id } of owners.results ?? []) await runMetrics(env.DB, owner_id, null, false);
};
export default metricsBackground;
export const config = { background: true };
