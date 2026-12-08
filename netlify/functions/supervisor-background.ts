import { env } from "../../lib/runtime";
import { localDate } from "../../lib/autopilot";
import { ensureSupervisorTables, readSettings, storeProposal } from "../../lib/supervisor-store";
import { DAILY_REVIEW_PROMPT, askSupervisor, collectProductionSnapshot, spanishDay, type SupervisorHooks } from "../../lib/supervisor";
import { autoRepair, prepareAction, runReadTool } from "../../lib/supervisor-tools";

declare const Netlify: { env: { get(name: string): string | undefined } };

type Ai = { key: string; baseUrl: string; model?: string };

function aiConfig(): Ai | null {
  const key = Netlify.env.get("OPENAI_API_KEY") || Netlify.env.get("NETLIFY_AI_GATEWAY_KEY");
  if (!key) return null;
  return {
    key,
    baseUrl: Netlify.env.get("OPENAI_BASE_URL") || Netlify.env.get("NETLIFY_AI_GATEWAY_URL") || "https://api.openai.com",
    model: Netlify.env.get("SUPERVISOR_AGENT_MODEL"),
  };
}

function hooksFor(db: D1Database, ownerId: string, jobId: string): SupervisorHooks {
  return {
    readTool: (name, args) => runReadTool(db, ownerId, name, args),
    propose: async (type, args) => {
      const proposal = await prepareAction(db, ownerId, type, args);
      return "error" in proposal ? proposal : storeProposal(db, ownerId, jobId, proposal);
    },
  };
}

async function finish(db: D1Database, jobId: string, work: () => Promise<string>) {
  try {
    const answer = await work();
    await db.prepare("UPDATE supervisor_jobs SET status = 'completed', answer = ?, updated_at = ? WHERE id = ?").bind(answer, Date.now(), jobId).run();
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "El jefe de agentes no pudo responder.";
    console.error("Social Studio supervisor failed", message);
    await db.prepare("UPDATE supervisor_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?").bind(message, Date.now(), jobId).run();
  }
}

/** Revisión diaria: una por usuario y día, con reparación automática si está activada. */
async function dailyReviews(db: D1Database, ai: Ai) {
  const now = Date.now();
  const label = `Revisión diaria · ${spanishDay(localDate(now))}`;
  const owners = (await db.prepare("SELECT DISTINCT owner_id FROM brand_registry WHERE active = 1").all<{ owner_id: string }>()).results ?? [];
  for (const { owner_id: ownerId } of owners) {
    const settings = await readSettings(db, ownerId);
    if (!settings.dailyReport) continue;
    const done = await db.prepare("SELECT id FROM supervisor_jobs WHERE owner_id = ? AND kind = 'daily' AND question = ?").bind(ownerId, label).first();
    if (done) continue;
    const jobId = crypto.randomUUID();
    await db.prepare("INSERT INTO supervisor_jobs (id, owner_id, question, status, kind, created_at, updated_at) VALUES (?, ?, ?, 'processing', 'daily', ?, ?)")
      .bind(jobId, ownerId, label, now, now).run();
    await finish(db, jobId, async () => {
      let note = "";
      if (settings.autoRepair) {
        const repair = await autoRepair(db, ownerId);
        note = repair.skippedForCredits
          ? "\nReparación automática: no se reintentó nada porque hay errores por créditos de IA agotados."
          : repair.repaired.length
            ? `\nReparación automática ya hecha hoy: ${repair.repaired.map(item => `${item.pieces} pieza(s) de ${item.brand} vueltas a la cola`).join("; ")}. Menciónalo.`
            : "";
      }
      const snapshot = await collectProductionSnapshot(db, ownerId);
      const history = await db.prepare(`SELECT question, answer FROM supervisor_jobs WHERE owner_id = ? AND kind = 'daily' AND status = 'completed'
        ORDER BY created_at DESC LIMIT 1`).bind(ownerId).all<{ question: string; answer: string }>();
      return askSupervisor(snapshot, DAILY_REVIEW_PROMPT + note, history.results ?? [], ai, hooksFor(db, ownerId, jobId));
    });
  }
}

// Responde una pregunta al Jefe de agentes, o hace la revisión diaria, fuera del tiempo límite de las rutas.
export default async (request: Request) => {
  const secret = Netlify.env.get("CRON_SECRET");
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return;
  if (!env.DB) return;
  const body = await request.json().catch(() => ({})) as { jobId?: string; daily?: boolean };
  const db = await ensureSupervisorTables(env.DB);
  const ai = aiConfig();
  if (body.daily) {
    if (!ai) { console.error("Social Studio supervisor daily review skipped: no AI provider"); return; }
    await dailyReviews(db, ai);
    return;
  }
  const job = await db.prepare("UPDATE supervisor_jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending' RETURNING owner_id, question, created_at")
    .bind(Date.now(), body.jobId ?? "").first<{ owner_id: string; question: string; created_at: number }>();
  if (!job) return;
  await finish(db, body.jobId!, async () => {
    if (!ai) throw new Error("No hay proveedor de IA configurado para el jefe de agentes.");
    const history = await db.prepare(`SELECT question, answer FROM supervisor_jobs
      WHERE owner_id = ? AND status = 'completed' AND created_at < ? ORDER BY created_at DESC LIMIT 6`)
      .bind(job.owner_id, job.created_at).all<{ question: string; answer: string }>();
    const snapshot = await collectProductionSnapshot(db, job.owner_id);
    return askSupervisor(snapshot, job.question, (history.results ?? []).reverse(), ai, hooksFor(db, job.owner_id, body.jobId!));
  });
};
export const config = { background: true };
