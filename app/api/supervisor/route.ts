import { env } from "@/lib/runtime";
import { launchBackground } from "@/lib/netlify-jobs";
import { collectProductionSnapshot } from "@/lib/supervisor";
import { actionsForJobs, ensureSupervisorTables, readSettings, saveSettings } from "@/lib/supervisor-store";

const STALE_MS = 5 * 60_000;
const noStore = { "cache-control": "no-store" };
type Job = { id: string; question: string; status: string; answer: string | null; error: string | null; kind: string; created_at: number };

const owner = (request: Request) => request.headers.get("oai-authenticated-user-id");
const stale = (job: Job) => ["pending", "processing"].includes(job.status) && Date.now() - job.created_at > (job.kind === "daily" ? 20 * 60_000 : STALE_MS)
  ? { ...job, status: "failed", error: "La respuesta se interrumpió. Pregunta de nuevo." } : job;

// GET sin parámetros: informe, historial con acciones y ajustes (sin costo de IA).
// GET ?jobId=: estado de una pregunta en curso. GET ?alerts=1: contadores para el menú.
export async function GET(request: Request) {
  const ownerId = owner(request);
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  try {
    const db = await ensureSupervisorTables(env.DB);
    const params = new URL(request.url).searchParams;
    const jobId = params.get("jobId");
    if (jobId) {
      const job = await db.prepare("SELECT id, question, status, answer, error, kind, created_at FROM supervisor_jobs WHERE id = ? AND owner_id = ?")
        .bind(jobId, ownerId).first<Job>();
      if (!job) return Response.json({ error: "Pregunta no encontrada." }, { status: 404 });
      const actions = await actionsForJobs(db, ownerId, [job.id]);
      return Response.json({ ...stale(job), actions: actions.get(job.id) ?? [] }, { headers: noStore });
    }
    const snapshot = await collectProductionSnapshot(env.DB, ownerId);
    if (params.get("alerts")) {
      return Response.json({
        errors: snapshot.alerts.filter(alert => alert.level === "error").length,
        warnings: snapshot.alerts.filter(alert => alert.level === "warning").length,
        pendingActions: snapshot.totals.pendingActions,
      }, { headers: noStore });
    }
    const [history, settings] = await Promise.all([
      db.prepare("SELECT id, question, status, answer, error, kind, created_at FROM supervisor_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 20")
        .bind(ownerId).all<Job>(),
      readSettings(db, ownerId),
    ]);
    const turns = (history.results ?? []).reverse().map(stale);
    const actions = await actionsForJobs(db, ownerId, turns.map(turn => turn.id));
    return Response.json({ snapshot, settings, history: turns.map(turn => ({ ...turn, actions: actions.get(turn.id) ?? [] })) }, { headers: noStore });
  } catch (error) {
    console.error("Supervisor snapshot failed", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return Response.json({ error: "No se pudo leer el estado de los agentes." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const ownerId = owner(request);
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  if (!env.OPENAI_API_KEY && !process.env.NETLIFY_AI_GATEWAY_KEY) return Response.json({ error: "No hay proveedor de IA configurado." }, { status: 503 });
  let question = "";
  try { question = String((await request.json() as { question?: unknown }).question ?? "").trim(); }
  catch { return Response.json({ error: "No pudimos leer la pregunta." }, { status: 400 }); }
  if (question.length < 3 || question.length > 800) return Response.json({ error: "Escribe una pregunta de 3 a 800 caracteres." }, { status: 400 });
  const db = await ensureSupervisorTables(env.DB);
  const busy = await db.prepare("SELECT id FROM supervisor_jobs WHERE owner_id = ? AND kind = 'chat' AND status IN ('pending','processing') AND created_at > ? LIMIT 1")
    .bind(ownerId, Date.now() - STALE_MS).first();
  if (busy) return Response.json({ error: "El jefe de agentes todavía está respondiendo la pregunta anterior." }, { status: 409 });
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.prepare("INSERT INTO supervisor_jobs (id, owner_id, question, status, kind, created_at, updated_at) VALUES (?, ?, ?, 'pending', 'chat', ?, ?)")
    .bind(id, ownerId, question, now, now).run();
  try { await launchBackground("supervisor-background", { jobId: id }); }
  catch {
    await db.prepare("UPDATE supervisor_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .bind("No se pudo iniciar la respuesta.", Date.now(), id).run();
    return Response.json({ error: "No se pudo iniciar el jefe de agentes. Revisa SITE_ORIGIN, CRON_SECRET y las funciones de Netlify." }, { status: 503 });
  }
  return Response.json({ jobId: id, status: "pending" }, { status: 202 });
}

// Ajustes: revisión diaria y reparación automática.
export async function PATCH(request: Request) {
  const ownerId = owner(request);
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  let input: { dailyReport?: unknown; autoRepair?: unknown };
  try { input = await request.json(); } catch { return Response.json({ error: "Revisa los ajustes." }, { status: 400 }); }
  const db = await ensureSupervisorTables(env.DB);
  const current = await readSettings(db, ownerId);
  const settings = {
    dailyReport: typeof input.dailyReport === "boolean" ? input.dailyReport : current.dailyReport,
    autoRepair: typeof input.autoRepair === "boolean" ? input.autoRepair : current.autoRepair,
  };
  await saveSettings(db, ownerId, settings);
  return Response.json({ settings });
}

// Borra el historial de conversación con el jefe de agentes y sus propuestas sin decidir.
export async function DELETE(request: Request) {
  const ownerId = owner(request);
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  const db = await ensureSupervisorTables(env.DB);
  await db.batch([
    db.prepare("DELETE FROM supervisor_actions WHERE owner_id = ? AND status = 'proposed' AND job_id IN (SELECT id FROM supervisor_jobs WHERE owner_id = ? AND status NOT IN ('pending','processing'))").bind(ownerId, ownerId),
    db.prepare("DELETE FROM supervisor_jobs WHERE owner_id = ? AND status NOT IN ('pending','processing')").bind(ownerId),
  ]);
  return Response.json({ cleared: true });
}
