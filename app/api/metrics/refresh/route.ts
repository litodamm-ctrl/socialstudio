import { env } from "@/lib/runtime";
import { claimMetricsRun, releaseMetricsRun } from "@/lib/metrics";
import { launchBackground } from "@/lib/netlify-jobs";

/** Pide una actualización de métricas en segundo plano; si ya hay una en curso, no lanza otra. */
export async function POST(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "El calendario no está disponible." }, { status: 503 });
  const runId = await claimMetricsRun(env.DB, ownerId);
  if (!runId) return Response.json({ running: true }, { status: 202 });
  try {
    await launchBackground("metrics-background", { ownerId, runId });
    return Response.json({ running: true }, { status: 202 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo iniciar la actualización.";
    await releaseMetricsRun(env.DB, ownerId, runId, message);
    return Response.json({ error: "No se pudo iniciar la actualización de métricas." }, { status: 503 });
  }
}
