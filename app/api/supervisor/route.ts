import { env } from "@/lib/runtime";
import { ensureSupervisorJobs, launchBackground } from "@/lib/netlify-jobs";
import { collectProductionSnapshot } from "@/lib/supervisor";

const STALE_MS = 5 * 60_000;
const noStore = { "cache-control": "no-store" };

// GET sin jobId: informe de producción e historial (sin costo de IA).
// GET con jobId: estado de una pregunta en curso.
export async function GET(request: Request) {
  const owner = request.headers.get("oai-authenticated-user-id");
  if (!owner) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  try {
    const db = await ensureSupervisorJobs(env.DB);
    const jobId = new URL(request.url).searchParams.get("jobId");
    if (jobId) {
      const job = await db.prepare("SELECT id, question, status, answer, error, created_at FROM supervisor_jobs WHERE id = ? AND owner_id = ?")
        .bind(jobId, owner).first<{ id: string; question: string; status: string; answer: string | null; error: string | null; created_at: number }>();
      if (!job) return Response.json({ error: "Pregunta no encontrada." }, { status: 404 });
      if (["pending", "processing"].includes(job.status) && Date.now() - job.created_at > STALE_MS) {
        return Response.json({ ...job, status: "failed", error: "La respuesta se interrumpió. Pregunta de nuevo." }, { headers: noStore });
      }
      return Response.json(job, { headers: noStore });
    }
    const [snapshot, history] = await Promise.all([
      collectProductionSnapshot(env.DB, owner),
      db.prepare("SELECT id, question, status, answer, error, created_at FROM supervisor_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT 20")
        .bind(owner).all<{ id: string; question: string; status: string; answer: string | null; error: string | null; created_at: number }>(),
    ]);
    const turns = (history.results ?? []).reverse().map(job =>
      ["pending", "processing"].includes(job.status) && Date.now() - job.created_at > STALE_MS
        ? { ...job, status: "failed", error: "La respuesta se interrumpió. Pregunta de nuevo." } : job);
    return Response.json({ snapshot, history: turns }, { headers: noStore });
  } catch (error) {
    console.error("Supervisor snapshot failed", error instanceof Error ? error.message.slice(0, 200) : "unknown");
    return Response.json({ error: "No se pudo leer el estado de los agentes." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const owner = request.headers.get("oai-authenticated-user-id");
  if (!owner) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  if (!env.OPENAI_API_KEY && !process.env.NETLIFY_AI_GATEWAY_KEY) return Response.json({ error: "No hay proveedor de IA configurado." }, { status: 503 });
  let question = "";
  try { question = String((await request.json() as { question?: unknown }).question ?? "").trim(); }
  catch { return Response.json({ error: "No pudimos leer la pregunta." }, { status: 400 }); }
  if (question.length < 3 || question.length > 800) return Response.json({ error: "Escribe una pregunta de 3 a 800 caracteres." }, { status: 400 });
  const db = await ensureSupervisorJobs(env.DB);
  const busy = await db.prepare("SELECT id FROM supervisor_jobs WHERE owner_id = ? AND status IN ('pending','processing') AND created_at > ? LIMIT 1")
    .bind(owner, Date.now() - STALE_MS).first();
  if (busy) return Response.json({ error: "El jefe de agentes todavía está respondiendo la pregunta anterior." }, { status: 409 });
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.prepare("INSERT INTO supervisor_jobs (id, owner_id, question, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)")
    .bind(id, owner, question, now, now).run();
  try { await launchBackground("supervisor-background", { jobId: id }); }
  catch {
    await db.prepare("UPDATE supervisor_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .bind("No se pudo iniciar la respuesta.", Date.now(), id).run();
    return Response.json({ error: "No se pudo iniciar el jefe de agentes. Revisa SITE_ORIGIN, CRON_SECRET y las funciones de Netlify." }, { status: 503 });
  }
  return Response.json({ jobId: id, status: "pending" }, { status: 202 });
}

// Borra el historial de conversación con el jefe de agentes.
export async function DELETE(request: Request) {
  const owner = request.headers.get("oai-authenticated-user-id");
  if (!owner) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La base de datos no está disponible." }, { status: 503 });
  const db = await ensureSupervisorJobs(env.DB);
  await db.prepare("DELETE FROM supervisor_jobs WHERE owner_id = ? AND status NOT IN ('pending','processing')").bind(owner).run();
  return Response.json({ cleared: true });
}
