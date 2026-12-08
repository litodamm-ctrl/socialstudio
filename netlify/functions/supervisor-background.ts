import { env } from "../../lib/runtime";
import { ensureSupervisorJobs } from "../../lib/netlify-jobs";
import { askSupervisor, collectProductionSnapshot } from "../../lib/supervisor";

declare const Netlify: { env: { get(name: string): string | undefined } };

// Responde una pregunta al Jefe de agentes fuera del tiempo límite de las rutas normales.
export default async (request: Request) => {
  const secret = Netlify.env.get("CRON_SECRET");
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return;
  if (!env.DB) return;
  const { jobId } = await request.json() as { jobId?: string };
  const db = await ensureSupervisorJobs(env.DB);
  const job = await db.prepare("UPDATE supervisor_jobs SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending' RETURNING owner_id, question, created_at")
    .bind(Date.now(), jobId ?? "").first<{ owner_id: string; question: string; created_at: number }>();
  if (!job) return;
  try {
    const key = Netlify.env.get("OPENAI_API_KEY") || Netlify.env.get("NETLIFY_AI_GATEWAY_KEY");
    const baseUrl = Netlify.env.get("OPENAI_BASE_URL") || Netlify.env.get("NETLIFY_AI_GATEWAY_URL") || "https://api.openai.com";
    if (!key) throw new Error("No hay proveedor de IA configurado para el jefe de agentes.");
    const history = await db.prepare(`SELECT question, answer FROM supervisor_jobs
      WHERE owner_id = ? AND status = 'completed' AND created_at < ? ORDER BY created_at DESC LIMIT 6`)
      .bind(job.owner_id, job.created_at).all<{ question: string; answer: string }>();
    const snapshot = await collectProductionSnapshot(env.DB, job.owner_id);
    const answer = await askSupervisor(snapshot, job.question, (history.results ?? []).reverse(), {
      key, baseUrl, model: Netlify.env.get("SUPERVISOR_AGENT_MODEL"),
    });
    await db.prepare("UPDATE supervisor_jobs SET status = 'completed', answer = ?, updated_at = ? WHERE id = ?")
      .bind(answer, Date.now(), jobId).run();
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "El jefe de agentes no pudo responder.";
    console.error("Social Studio supervisor failed", message);
    await db.prepare("UPDATE supervisor_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .bind(message, Date.now(), jobId).run();
  }
};
export const config = { background: true };
