import { env } from "@/lib/runtime";
import { launchBackground } from "@/lib/netlify-jobs";
import { ACTION_TTL_MS, ensureSupervisorTables, type StoredAction } from "@/lib/supervisor-store";
import { executeAction, isActionType } from "@/lib/supervisor-tools";

// David confirma o descarta una acción propuesta por el jefe de agentes.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  const { id } = await context.params;
  let decision: unknown;
  try { decision = (await request.json() as { decision?: unknown }).decision; } catch { return Response.json({ error: "Revisa la decisión." }, { status: 400 }); }
  if (decision !== "confirm" && decision !== "dismiss") return Response.json({ error: "Decisión no válida." }, { status: 400 });
  const db = await ensureSupervisorTables(env.DB);
  const now = Date.now();
  // Se reclama la acción de forma atómica para que un doble clic no la ejecute dos veces.
  const action = await db.prepare(`UPDATE supervisor_actions SET status = ?, updated_at = ?
    WHERE id = ? AND owner_id = ? AND status = 'proposed' AND created_at > ? RETURNING *`)
    .bind(decision === "confirm" ? "executing" : "dismissed", now, id, ownerId, now - ACTION_TTL_MS).first<StoredAction>();
  if (!action) {
    const current = await db.prepare("SELECT status, created_at FROM supervisor_actions WHERE id = ? AND owner_id = ?").bind(id, ownerId).first<{ status: string; created_at: number }>();
    if (!current) return Response.json({ error: "Acción no encontrada." }, { status: 404 });
    const expired = current.status === "proposed";
    return Response.json({ error: expired ? "La propuesta venció. Pide al jefe una nueva." : "Esta acción ya se decidió." }, { status: 409 });
  }
  if (decision === "dismiss") return Response.json({ status: "dismissed", result: null });
  if (!isActionType(action.type)) {
    await db.prepare("UPDATE supervisor_actions SET status = 'failed', result = ?, updated_at = ? WHERE id = ?").bind("Acción no disponible.", Date.now(), id).run();
    return Response.json({ status: "failed", result: "Acción no disponible." });
  }
  try {
    const result = await executeAction(env.DB, ownerId, action.type, JSON.parse(action.params) as Record<string, unknown>, {
      configReady: Boolean((env.OPENAI_API_KEY || process.env.NETLIFY_AI_GATEWAY_KEY) && env.BUCKET && process.env.CRON_SECRET && env.SITE_ORIGIN && env.INSTAGRAM_TOKEN_ENCRYPTION_KEY),
      launchAgent: () => launchBackground("agent-background"),
    });
    await db.prepare("UPDATE supervisor_actions SET status = 'executed', result = ?, updated_at = ? WHERE id = ?").bind(result, Date.now(), id).run();
    return Response.json({ status: "executed", result });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "No se pudo ejecutar la acción.";
    await db.prepare("UPDATE supervisor_actions SET status = 'failed', result = ?, updated_at = ? WHERE id = ?").bind(message, Date.now(), id).run();
    return Response.json({ status: "failed", result: message });
  }
}
