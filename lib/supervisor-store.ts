import type { ActionProposal } from "./supervisor-tools";

// Tablas del Jefe de agentes: preguntas y revisiones (supervisor_jobs), acciones propuestas
// (supervisor_actions) y ajustes por usuario (supervisor_settings).

export const ACTION_TTL_MS = 24 * 3_600_000;
export type SupervisorSettings = { dailyReport: boolean; autoRepair: boolean };
export type StoredAction = { id: string; job_id: string; type: string; params: string; summary: string; cost: string | null; status: string; result: string | null; created_at: number; updated_at: number };

export async function ensureSupervisorTables(db: D1Database) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS supervisor_jobs (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, question TEXT NOT NULL,
    status TEXT NOT NULL, answer TEXT, error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS supervisor_jobs_owner_idx ON supervisor_jobs(owner_id, created_at)").run();
  try { await db.prepare("ALTER TABLE supervisor_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'").run(); }
  catch (error) { if (!(error instanceof Error && /duplicate column/i.test(error.message))) throw error; }
  await db.prepare(`CREATE TABLE IF NOT EXISTS supervisor_actions (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, job_id TEXT NOT NULL, type TEXT NOT NULL, params TEXT NOT NULL,
    summary TEXT NOT NULL, cost TEXT, status TEXT NOT NULL DEFAULT 'proposed', result TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS supervisor_actions_job_idx ON supervisor_actions(job_id)").run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS supervisor_settings (
    owner_id TEXT PRIMARY KEY, daily_report INTEGER NOT NULL DEFAULT 1, auto_repair INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  )`).run();
  return db;
}

export async function readSettings(db: D1Database, ownerId: string): Promise<SupervisorSettings> {
  const row = await db.prepare("SELECT daily_report, auto_repair FROM supervisor_settings WHERE owner_id = ?").bind(ownerId).first<{ daily_report: number; auto_repair: number }>();
  return { dailyReport: row ? row.daily_report === 1 : true, autoRepair: row ? row.auto_repair === 1 : false };
}

export async function saveSettings(db: D1Database, ownerId: string, settings: SupervisorSettings) {
  await db.prepare(`INSERT INTO supervisor_settings (owner_id, daily_report, auto_repair, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET daily_report = excluded.daily_report, auto_repair = excluded.auto_repair, updated_at = excluded.updated_at`)
    .bind(ownerId, settings.dailyReport ? 1 : 0, settings.autoRepair ? 1 : 0, Date.now()).run();
}

/** Guarda una propuesta; si ya hay una igual pendiente, devuelve esa en lugar de duplicarla. */
export async function storeProposal(db: D1Database, ownerId: string, jobId: string, proposal: ActionProposal, now = Date.now()) {
  const params = JSON.stringify(proposal.params);
  const existing = await db.prepare(`SELECT id, summary FROM supervisor_actions WHERE owner_id = ? AND type = ? AND params = ?
    AND status = 'proposed' AND created_at > ?`).bind(ownerId, proposal.type, params, now - ACTION_TTL_MS).first<{ id: string; summary: string }>();
  if (existing) return existing;
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO supervisor_actions (id, owner_id, job_id, type, params, summary, cost, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`).bind(id, ownerId, jobId, proposal.type, params, proposal.summary, proposal.cost, now, now).run();
  return { id, summary: proposal.summary };
}

/** Acciones de varias respuestas, con las propuestas viejas marcadas como vencidas. */
export async function actionsForJobs(db: D1Database, ownerId: string, jobIds: string[], now = Date.now()) {
  if (!jobIds.length) return new Map<string, Array<Omit<StoredAction, "params">>>();
  const rows = (await db.prepare(`SELECT id, job_id, type, summary, cost, status, result, created_at, updated_at FROM supervisor_actions
    WHERE owner_id = ? AND job_id IN (${jobIds.map(() => "?").join(",")}) ORDER BY created_at`).bind(ownerId, ...jobIds)
    .all<Omit<StoredAction, "params">>()).results ?? [];
  const byJob = new Map<string, Array<Omit<StoredAction, "params">>>();
  for (const row of rows) {
    const item = row.status === "proposed" && now - row.created_at > ACTION_TTL_MS ? { ...row, status: "expired" } : row;
    byJob.set(row.job_id, [...(byJob.get(row.job_id) ?? []), item]);
  }
  return byJob;
}
