import { addDays, localDate } from "./autopilot";
import { SUPERVISOR_TOOLS, isActionType, isReadTool, type ActionType, type ReadTool } from "./supervisor-tools";

// Jefe de agentes: lee el estado de todos los agentes (creativo, piloto automático,
// publicadores y renovación de calendario) para todas las marcas activas, tengan o
// no cuentas vinculadas. El informe solo lee; las acciones viven en supervisor-tools
// y se ejecutan únicamente cuando David las confirma.

export type AlertLevel = "error" | "warning" | "info";
export type SupervisorAlert = { level: AlertLevel; brand: string | null; message: string };
export type BrandReport = {
  name: string;
  color: string;
  initials: string;
  accounts: { instagram: string | null; instagramExpiresAt: string | null; facebook: string | null; tiktok: string | null; youtube: string | null };
  autopilot: {
    enabled: boolean;
    stories: boolean;
    postingDays: number[];
    feedTime: string;
    storyTime: string;
    /** El planificador procesa la marca solo si no hay bloqueos. */
    running: boolean;
    blockers: string[];
    cycleEnd: string | null;
  };
  production: {
    pending: number;
    processing: number;
    failed: number;
    completed: number;
    skipped: number;
    /** Última fecha futura con pieza de feed ya generada. */
    feedReadyThrough: string | null;
    storiesReadyThrough: string | null;
    nextPending: string | null;
    lastGeneratedAt: string | null;
    failures: Array<{ date: string; format: string; attempts: number; error: string }>;
  };
  calendar: {
    feedNext7: number;
    storiesNext7: number;
    scheduledNext30: number;
    drafts: number;
    nextPostAt: string | null;
    /** Días de publicación de los próximos 14 sin pieza programada (solo con piloto activo). */
    gapsNext14: string[];
  };
  publishing: {
    publishedLast7: number;
    failedLast7: number;
    facebookFailedLast7: number;
    lastPublishedAt: string | null;
    stuck: number;
    recentErrors: string[];
  };
  tiktok: { queued: number; failedLast7: number; publishedLast7: number };
  youtube: { queued: number; failedLast7: number; publishedLast7: number };
  calendarRefresh: { pending: number; failed: number };
};
export type ProductionSnapshot = {
  generatedAt: string;
  today: string;
  timezone: "America/Bogota";
  totals: {
    brands: number;
    instagramConnected: number;
    autopilotEnabled: number;
    autopilotRunning: number;
    piecesPending: number;
    piecesFailed: number;
    scheduledNext7: number;
    publishedLast7: number;
    publishFailedLast7: number;
    activeWorkers: number;
    lastGeneratedAt: string | null;
    pendingActions: number;
  };
  /** Acciones del jefe de los últimos 7 días, para que sepa qué se hizo. */
  recentActions: Array<{ summary: string; status: string; result: string | null; at: string | null }>;
  alerts: SupervisorAlert[];
  brands: BrandReport[];
};

type Row = Record<string, unknown>;
const DAY_MS = 86_400_000;
const iso = (value: unknown) => typeof value === "number" && value > 0 ? new Date(value).toISOString() : null;
const num = (value: unknown) => Number(value ?? 0) || 0;
const text = (value: unknown) => typeof value === "string" ? value : "";
/** Fecha local de Bogotá (AAAA-MM-DD) de un instante ISO en UTC. */
export const bogotaDate = (at: string) => new Date(Date.parse(at) - 5 * 3_600_000).toISOString().slice(0, 10);
const shortError = (value: unknown) => text(value).replace(/\s+/g, " ").trim().slice(0, 220);
const CREDITS = /cr[eé]ditos?|credit/i;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** "12 de diciembre" a partir de AAAA-MM-DD. */
export const spanishDay = (date: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));

/** Las tablas se crean al usar cada función; si aún no existe, esa parte del informe queda vacía. */
async function rows<T extends Row>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  try {
    return (await db.prepare(sql).bind(...params).all<T>()).results ?? [];
  } catch (error) {
    if (error instanceof Error && /no such (table|column)/i.test(error.message)) return [];
    throw error;
  }
}

function parseDays(value: unknown): number[] {
  try {
    const parsed = JSON.parse(text(value));
    return Array.isArray(parsed) ? parsed.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  } catch { return []; }
}

export async function collectProductionSnapshot(db: D1Database, ownerId: string, now = Date.now()): Promise<ProductionSnapshot> {
  const today = localDate(now);
  const weekAgo = now - 7 * DAY_MS;
  const windowStart = new Date(now - 2 * DAY_MS).toISOString();
  const windowEnd = new Date(now + 31 * DAY_MS).toISOString();
  const [brands, instagram, facebook, tiktokAccounts, youtubeAccounts, slots, generated, failures, cycles, upcoming, drafts, jobs, tiktokJobs, youtubeJobs, refresh, workers, actions] = await Promise.all([
    rows(db, `SELECT id, name, color, initials, auto_schedule, auto_stories, posting_days, preferred_time, story_time,
      length(trim(brand_essence)) AS essence_length FROM brand_registry WHERE owner_id = ? AND active = 1 ORDER BY name`, ownerId),
    rows(db, "SELECT brand, username, token_expires_at FROM instagram_accounts WHERE owner_id = ?", ownerId),
    rows(db, "SELECT brand, page_name FROM facebook_accounts WHERE owner_id = ?", ownerId),
    rows(db, "SELECT brand_id, nickname FROM tiktok_accounts WHERE owner_id = ? AND active = 1", ownerId),
    rows(db, "SELECT brand_id, title FROM youtube_accounts WHERE owner_id = ? AND active = 1", ownerId),
    rows(db, `SELECT brand_id, status, media_type, COUNT(*) AS total, MIN(local_date) AS first_date, MAX(local_date) AS last_date
      FROM autopilot_slots WHERE owner_id = ? AND local_date >= ? GROUP BY brand_id, status, media_type`, ownerId, today),
    rows(db, "SELECT brand_id, MAX(updated_at) AS last_at FROM autopilot_slots WHERE owner_id = ? AND status = 'completed' GROUP BY brand_id", ownerId),
    rows(db, `SELECT brand_id, local_date, media_type, attempts, last_error FROM autopilot_slots
      WHERE owner_id = ? AND status = 'failed' AND local_date >= ? ORDER BY local_date, media_type LIMIT 80`, ownerId, today),
    rows(db, "SELECT brand_id, MAX(end_date) AS end_date FROM autopilot_cycles WHERE owner_id = ? GROUP BY brand_id", ownerId),
    rows(db, `SELECT p.brand, p.media_type, p.scheduled_at, j.status AS job_status FROM posts p
      LEFT JOIN instagram_publish_jobs j ON j.post_id = p.id
      WHERE p.owner_id = ? AND p.status = 'scheduled' AND p.scheduled_at >= ? AND p.scheduled_at < ?`, ownerId, windowStart, windowEnd),
    rows(db, "SELECT brand, COUNT(*) AS total FROM posts WHERE owner_id = ? AND status = 'draft' GROUP BY brand", ownerId),
    rows(db, `SELECT p.brand, j.status, j.facebook_status, j.last_error, j.facebook_error, j.updated_at FROM instagram_publish_jobs j
      JOIN posts p ON p.id = j.post_id WHERE j.owner_id = ? AND j.updated_at >= ? ORDER BY j.updated_at DESC LIMIT 600`, ownerId, weekAgo),
    rows(db, "SELECT brand_id, status, updated_at FROM tiktok_jobs WHERE owner_id = ? AND (updated_at >= ? OR status = 'queued') LIMIT 300", ownerId, weekAgo),
    rows(db, "SELECT brand_id, status, updated_at FROM youtube_jobs WHERE owner_id = ? AND (updated_at >= ? OR status = 'queued') LIMIT 600", ownerId, weekAgo),
    rows(db, "SELECT brand_id, status, COUNT(*) AS total FROM calendar_refresh WHERE owner_id = ? GROUP BY brand_id, status", ownerId),
    rows(db, "SELECT COUNT(*) AS total FROM autopilot_worker WHERE lease_until > ?", now),
    rows(db, `SELECT summary, status, result, updated_at FROM supervisor_actions WHERE owner_id = ? AND updated_at >= ?
      ORDER BY updated_at DESC LIMIT 15`, ownerId, weekAgo),
  ]);

  const alerts: SupervisorAlert[] = [];
  const reports: BrandReport[] = [];
  const tomorrow = addDays(today, 1);

  for (const brand of brands) {
    const id = text(brand.id);
    const name = text(brand.name);
    const ig = instagram.find(row => row.brand === name);
    const fb = facebook.find(row => row.brand === name);
    const tt = tiktokAccounts.find(row => row.brand_id === id);
    const yt = youtubeAccounts.find(row => row.brand_id === id);
    const enabled = num(brand.auto_schedule) === 1;
    const stories = num(brand.auto_stories) === 1;
    const postingDays = parseDays(brand.posting_days);
    const blockers: string[] = [];
    if (enabled && !ig) blockers.push("No tiene Instagram conectado: el piloto automático no genera contenido para esta marca.");
    if (enabled && num(brand.essence_length) < 20) blockers.push("La esencia de marca tiene menos de 20 caracteres: el piloto automático la ignora.");
    if (enabled && !postingDays.length) blockers.push("No tiene días de publicación seleccionados.");
    const running = enabled && !blockers.length;

    const brandSlots = slots.filter(row => row.brand_id === id);
    const count = (status: string) => brandSlots.filter(row => row.status === status).reduce((total, row) => total + num(row.total), 0);
    const readyThrough = (format: string) => brandSlots.filter(row => row.status === "completed" && row.media_type === format)
      .map(row => text(row.last_date)).sort().at(-1) ?? null;
    const nextPending = brandSlots.filter(row => row.status === "pending").map(row => text(row.first_date)).sort()[0] ?? null;
    const brandFailures = failures.filter(row => row.brand_id === id).map(row => ({
      date: text(row.local_date), format: text(row.media_type), attempts: num(row.attempts), error: shortError(row.last_error),
    }));

    const brandUpcoming = upcoming.filter(row => row.brand === name);
    const future = brandUpcoming.filter(row => Date.parse(text(row.scheduled_at)) >= now);
    const within = (days: number, format?: string) => future.filter(row =>
      Date.parse(text(row.scheduled_at)) < now + days * DAY_MS && (!format || (format === "Historia" ? row.media_type === "Historia" : row.media_type !== "Historia"))).length;
    // Más de 30 minutos después de su hora sin publicarse ni fallar: el publicador no la completó.
    const stuck = brandUpcoming.filter(row => {
      const at = Date.parse(text(row.scheduled_at));
      return at < now - 30 * 60_000 && !["published", "failed"].includes(text(row.job_status));
    }).length;

    const gaps: string[] = [];
    if (enabled) {
      const covered = new Set(future.map(row => `${bogotaDate(text(row.scheduled_at))}|${row.media_type === "Historia" ? "Historia" : "Imagen"}`));
      for (let offset = 0; offset < 14; offset++) {
        const date = addDays(tomorrow, offset);
        if (!postingDays.includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
        if (!covered.has(`${date}|Imagen`) || (stories && !covered.has(`${date}|Historia`))) gaps.push(date);
      }
    }

    const brandJobs = jobs.filter(row => row.brand === name);
    const published = brandJobs.filter(row => row.status === "published");
    const publishErrors = [...new Set(brandJobs.flatMap(row => [
      row.status === "failed" ? shortError(row.last_error) : "",
      row.facebook_status === "failed" ? `Facebook: ${shortError(row.facebook_error)}` : "",
    ]).filter(Boolean))].slice(0, 4);
    const brandTikTok = tiktokJobs.filter(row => row.brand_id === id);
    const brandYouTube = youtubeJobs.filter(row => row.brand_id === id);
    const brandRefresh = refresh.filter(row => row.brand_id === id);

    const report: BrandReport = {
      name, color: text(brand.color) || "#557b66", initials: text(brand.initials),
      accounts: {
        instagram: ig ? text(ig.username) : null,
        instagramExpiresAt: ig ? iso(num(ig.token_expires_at)) : null,
        facebook: fb ? text(fb.page_name) : null,
        tiktok: tt ? text(tt.nickname) : null,
        youtube: yt ? text(yt.title) : null,
      },
      autopilot: {
        enabled, stories, postingDays, running, blockers,
        feedTime: text(brand.preferred_time), storyTime: text(brand.story_time),
        cycleEnd: text(cycles.find(row => row.brand_id === id)?.end_date) || null,
      },
      production: {
        pending: count("pending"), processing: count("processing"), failed: count("failed"), completed: count("completed"), skipped: count("skipped"),
        feedReadyThrough: readyThrough("Imagen"), storiesReadyThrough: readyThrough("Historia"), nextPending,
        lastGeneratedAt: iso(num(generated.find(row => row.brand_id === id)?.last_at)),
        failures: brandFailures.slice(0, 8),
      },
      calendar: {
        feedNext7: within(7, "Imagen"), storiesNext7: within(7, "Historia"), scheduledNext30: within(30),
        drafts: num(drafts.find(row => row.brand === name)?.total),
        nextPostAt: future.map(row => text(row.scheduled_at)).sort()[0] ?? null,
        gapsNext14: gaps,
      },
      publishing: {
        publishedLast7: published.length,
        failedLast7: brandJobs.filter(row => row.status === "failed").length,
        facebookFailedLast7: brandJobs.filter(row => row.facebook_status === "failed").length,
        lastPublishedAt: iso(num(published[0]?.updated_at)),
        stuck,
        recentErrors: publishErrors,
      },
      tiktok: {
        queued: brandTikTok.filter(row => row.status === "queued").length,
        failedLast7: brandTikTok.filter(row => row.status === "failed" && num(row.updated_at) >= weekAgo).length,
        publishedLast7: brandTikTok.filter(row => row.status === "published" && num(row.updated_at) >= weekAgo).length,
      },
      youtube: {
        queued: brandYouTube.filter(row => row.status === "queued").length,
        failedLast7: brandYouTube.filter(row => ["failed", "uncertain"].includes(text(row.status)) && num(row.updated_at) >= weekAgo).length,
        publishedLast7: brandYouTube.filter(row => row.status === "published" && num(row.updated_at) >= weekAgo).length,
      },
      calendarRefresh: {
        pending: brandRefresh.filter(row => ["pending", "processing"].includes(text(row.status))).reduce((total, row) => total + num(row.total), 0),
        failed: brandRefresh.filter(row => row.status === "failed").reduce((total, row) => total + num(row.total), 0),
      },
    };
    reports.push(report);

    // Alertas de esta marca, de la más grave a la más leve.
    const expires = ig ? num(ig.token_expires_at) : 0;
    if (ig && expires && expires < now) alerts.push({ level: "error", brand: name, message: `El acceso a Instagram (@${report.accounts.instagram}) venció. Reconecta la cuenta para que se publique.` });
    else if (ig && expires && expires < now + 7 * DAY_MS) alerts.push({ level: "warning", brand: name, message: `El acceso a Instagram (@${report.accounts.instagram}) vence el ${spanishDay(bogotaDate(new Date(expires).toISOString()))}. Reconecta la cuenta antes de esa fecha.` });
    for (const blocker of blockers) alerts.push({ level: "warning", brand: name, message: blocker });
    if (report.publishing.failedLast7) alerts.push({ level: "error", brand: name, message: `${plural(report.publishing.failedLast7, "publicación de Instagram falló", "publicaciones de Instagram fallaron")} en los últimos 7 días.` });
    if (stuck) alerts.push({ level: "warning", brand: name, message: `${plural(stuck, "pieza pasó", "piezas pasaron")} su hora de publicación sin publicarse ni fallar.` });
    if (report.production.failed) alerts.push({ level: "warning", brand: name, message: `${plural(report.production.failed, "pieza futura del piloto quedó", "piezas futuras del piloto quedaron")} con error de generación.` });
    if (running && gaps.length) alerts.push({ level: "warning", brand: name, message: `${plural(gaps.length, "día de publicación", "días de publicación")} de las próximas dos semanas ${gaps.length === 1 ? "no tiene" : "no tienen"} contenido programado completo (desde el ${spanishDay(gaps[0])}).` });
    if (report.publishing.facebookFailedLast7) alerts.push({ level: "info", brand: name, message: `${plural(report.publishing.facebookFailedLast7, "réplica en Facebook falló", "réplicas en Facebook fallaron")} en los últimos 7 días.` });
    if (report.tiktok.failedLast7) alerts.push({ level: "info", brand: name, message: `${plural(report.tiktok.failedLast7, "publicación de TikTok falló", "publicaciones de TikTok fallaron")} en los últimos 7 días.` });
    if (report.youtube.failedLast7) alerts.push({ level: "warning", brand: name, message: `${plural(report.youtube.failedLast7, "Short de YouTube no se publicó o quedó", "Shorts de YouTube no se publicaron o quedaron")} por confirmar en los últimos 7 días.` });
  }

  const creditErrors = failures.some(row => CREDITS.test(text(row.last_error))) || jobs.some(row => CREDITS.test(text(row.last_error)));
  if (creditErrors) alerts.unshift({ level: "error", brand: null, message: "Hay errores por créditos de IA agotados. Recarga la cuenta del proveedor de IA para que el piloto siga generando." });
  const order: Record<AlertLevel, number> = { error: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);

  const sum = (pick: (report: BrandReport) => number) => reports.reduce((total, report) => total + pick(report), 0);
  const lastGeneratedAt = reports.map(report => report.production.lastGeneratedAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  return {
    generatedAt: new Date(now).toISOString(),
    today,
    timezone: "America/Bogota",
    totals: {
      brands: reports.length,
      instagramConnected: reports.filter(report => report.accounts.instagram).length,
      autopilotEnabled: reports.filter(report => report.autopilot.enabled).length,
      autopilotRunning: reports.filter(report => report.autopilot.running).length,
      piecesPending: sum(report => report.production.pending + report.production.processing),
      piecesFailed: sum(report => report.production.failed),
      scheduledNext7: sum(report => report.calendar.feedNext7 + report.calendar.storiesNext7),
      publishedLast7: sum(report => report.publishing.publishedLast7),
      publishFailedLast7: sum(report => report.publishing.failedLast7),
      activeWorkers: num(workers[0]?.total),
      lastGeneratedAt,
      pendingActions: actions.filter(row => row.status === "proposed" && num(row.updated_at) > now - DAY_MS).length,
    },
    recentActions: actions.filter(row => row.status !== "proposed").slice(0, 10)
      .map(row => ({ summary: text(row.summary), status: text(row.status), result: text(row.result) || null, at: iso(num(row.updated_at)) })),
    alerts,
    brands: reports,
  };
}

export const SUPERVISOR_INSTRUCTIONS = [
  "Eres el Jefe de agentes de Social Studio, la app de David para crear y programar contenido de sus marcas.",
  "Supervisas a todos los agentes, sin importar qué cuentas estén vinculadas: el agente creativo (crea imagen y copy de cada pieza), el piloto automático (prepara el calendario de cada marca y genera publicaciones de feed e historias), el publicador de Instagram con réplica en Facebook, el publicador de TikTok, el publicador de YouTube Shorts y la renovación de calendario.",
  "Recibes un informe de estado en JSON tomado de la base de datos en el momento de la pregunta. Explica cómo va la fabricación y publicación del contenido.",
  "Responde en español de Colombia, directo y concreto: empieza por la conclusión y da cifras, fechas y nombres de marca. Fechas como '9 de diciembre'; horas en Bogotá.",
  "Basa cada afirmación solo en el informe y en lo que devuelvan tus herramientas. Si un dato no está, consúltalo con una herramienta o dilo. Cuando propongas una causa que los datos no confirman, preséntala como probable.",
  "Cómo leer el informe: production cuenta piezas futuras del piloto por estado (pending = por generar, processing = generándose, failed = error de generación, completed = generada y programada, skipped = omitida). feedReadyThrough y storiesReadyThrough son la última fecha con pieza generada. calendar.gapsNext14 son días de publicación de las próximas dos semanas sin pieza programada. publishing cubre los últimos 7 días. stuck son piezas que pasaron su hora sin publicarse ni fallar. Una marca con autopilot.running = false no avanza; autopilot.blockers dice por qué. recentActions son acciones tuyas que David ya confirmó o descartó.",
  "Herramientas de consulta (se ejecutan al instante): ver_publicaciones, ver_errores y ver_marca. Úsalas cuando la pregunta pida detalle que el informe no trae, por ejemplo qué copy sale un día, el error exacto de una pieza o el id de una publicación.",
  "Herramientas de acción (reintentar_piezas_fallidas, pausar_piloto, activar_piloto, cambiar_historias, cambiar_horario, rellenar_huecos, generar_pieza, reprogramar_publicacion, reintentar_publicacion, cancelar_publicacion): NO ejecutan nada. Crean una propuesta que David confirma con un botón debajo de tu respuesta. Nunca digas que algo ya se hizo; di que quedó propuesto para que lo confirme.",
  "Propón acciones cuando David te pida hacer algo o cuando resuelvan claramente un problema del informe. Máximo 5 propuestas por respuesta, sin repetir propuestas que ya estén pendientes. Si una herramienta devuelve error, explica el motivo y qué debe hacer David. Advierte cuando una acción usa créditos de IA.",
  "Hay cosas que solo David puede hacer en Gestionar marcas: conectar o reconectar Instagram, Facebook, TikTok y Drive, escribir la esencia de marca y usar 'Recuperar calendario del agente' o 'Renovar feed con otras imágenes'. El canal de YouTube se conecta y los Shorts se programan en la sección YouTube Shorts. Los créditos de IA se recargan en la cuenta del proveedor de IA.",
  "Sé breve. Usa una lista solo cuando hables de varias marcas o varios problemas. No repitas el informe completo.",
].join("\n");

export const DAILY_REVIEW_PROMPT = "Haz la revisión diaria: resume en pocas líneas cómo amaneció la producción y la publicación de todas las marcas, qué se publicó y qué falló desde ayer, qué riesgos hay para los próximos días y qué debe hacer David hoy. Propón las acciones que resuelvan los problemas que encuentres.";

export type SupervisorTurn = { question: string; answer: string };
export type SupervisorHooks = {
  readTool: (name: ReadTool, args: Record<string, unknown>) => Promise<unknown>;
  propose: (type: ActionType, args: Record<string, unknown>) => Promise<{ id: string; summary: string } | { error: string }>;
};
type ResponseItem = { type?: string; call_id?: string; name?: string; arguments?: string; content?: Array<{ type?: string; text?: string }> };

/** Pregunta al jefe: puede consultar datos y proponer acciones antes de responder. */
export async function askSupervisor(snapshot: ProductionSnapshot, question: string, history: SupervisorTurn[], ai: { key: string; baseUrl: string; model?: string }, hooks?: SupervisorHooks) {
  const input: unknown[] = [
    ...history.slice(-6).flatMap(turn => [
      { role: "user", content: [{ type: "input_text", text: turn.question }] },
      { role: "assistant", content: [{ type: "output_text", text: turn.answer }] },
    ]),
    { role: "user", content: [
      { type: "input_text", text: `Informe de estado generado ${snapshot.generatedAt} (hoy en Bogotá: ${snapshot.today}):\n${JSON.stringify(snapshot)}` },
      { type: "input_text", text: `Pregunta de David: ${question}` },
    ] },
  ];
  // Hasta 8 rondas de herramientas; la última se pide sin herramientas para garantizar una respuesta.
  for (let round = 0; round < 9; round++) {
    const allowTools = Boolean(hooks) && round < 8;
    const response = await fetch(`${ai.baseUrl.replace(/\/$/, "")}/v1/responses`, {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `Bearer ${ai.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: ai.model || "gpt-6-luna", instructions: SUPERVISOR_INSTRUCTIONS, input, max_output_tokens: 3000,
        ...(allowTools ? { tools: SUPERVISOR_TOOLS, parallel_tool_calls: true } : {}),
      }),
    });
    const result = await response.json().catch(() => null) as { output_text?: string; error?: { message?: string }; output?: ResponseItem[] } | null;
    if (!response.ok || !result) {
      const message = result?.error?.message ?? "";
      if (response.status === 429 && /credit|quota/i.test(message)) throw new Error("La cuenta del proveedor de IA no tiene créditos disponibles.");
      throw new Error("El jefe de agentes no pudo responder ahora. Intenta de nuevo en un momento.");
    }
    const calls = (result.output ?? []).filter(item => item.type === "function_call" && item.call_id && item.name);
    if (!calls.length || !hooks) {
      const answer = result.output_text ?? (result.output ?? []).filter(item => item.type === "message")
        .flatMap(item => item.content ?? []).filter(item => item.type === "output_text").map(item => item.text ?? "").join("\n");
      if (!answer?.trim()) throw new Error("El jefe de agentes no devolvió respuesta.");
      return answer.trim();
    }
    for (const call of calls) {
      input.push({ type: "function_call", call_id: call.call_id, name: call.name, arguments: call.arguments ?? "{}" });
      let output: unknown;
      try {
        const args = JSON.parse(call.arguments || "{}") as Record<string, unknown>;
        if (isReadTool(call.name!)) output = await hooks.readTool(call.name, args);
        else if (isActionType(call.name!)) {
          const proposal = await hooks.propose(call.name, args);
          output = "error" in proposal ? proposal : { propuesta: proposal.id, resumen: proposal.summary, estado: "Pendiente de que David la confirme con el botón. No se ha ejecutado." };
        } else output = { error: "Herramienta desconocida." };
      } catch (error) {
        output = { error: error instanceof Error ? error.message.slice(0, 200) : "La herramienta falló." };
      }
      input.push({ type: "function_call_output", call_id: call.call_id, output: JSON.stringify(output).slice(0, 14_000) });
    }
  }
  throw new Error("El jefe de agentes no terminó su respuesta.");
}
