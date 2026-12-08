import { addDays, localDate } from "./autopilot";
import { retryFailedSlots } from "./autopilot-recovery";

// Herramientas del Jefe de agentes.
// Las consultas se ejecutan al momento. Las acciones solo se proponen: quedan guardadas
// y se ejecutan cuando David las confirma en la app, validando todo de nuevo.

const TOOL_DAY_MS = 86_400_000;
const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MAX_PIECES = 30;

export const ACTION_TYPES = [
  "reintentar_piezas_fallidas", "pausar_piloto", "activar_piloto", "cambiar_historias", "cambiar_horario",
  "rellenar_huecos", "generar_pieza", "reprogramar_publicacion", "reintentar_publicacion", "cancelar_publicacion",
] as const;
export type ActionType = typeof ACTION_TYPES[number];
export const READ_TOOLS = ["ver_publicaciones", "ver_errores", "ver_marca"] as const;
export type ReadTool = typeof READ_TOOLS[number];

export const isActionType = (name: string): name is ActionType => (ACTION_TYPES as readonly string[]).includes(name);
export const isReadTool = (name: string): name is ReadTool => (READ_TOOLS as readonly string[]).includes(name);

const brandParam = { type: "string", description: "Nombre de la marca tal como aparece en el informe." };
const postParam = { type: "string", description: "id de la publicación, obtenido con ver_publicaciones." };
const fn = (name: string, description: string, properties: Record<string, unknown>) => ({
  type: "function", name, description, strict: true,
  parameters: { type: "object", additionalProperties: false, properties, required: Object.keys(properties) },
});

/** Definiciones para la API de respuestas (function calling). */
export const SUPERVISOR_TOOLS = [
  fn("ver_publicaciones", "Consulta las publicaciones de una marca entre dos fechas (máximo 31 días): id, fecha y hora, formato, estado, error y el inicio del copy.", {
    marca: brandParam,
    desde: { type: "string", description: "Fecha inicial AAAA-MM-DD (hora de Bogotá)." },
    hasta: { type: "string", description: "Fecha final AAAA-MM-DD, incluida." },
    formato: { type: ["string", "null"], enum: ["Imagen", "Historia", "Reel", null], description: "Filtra por formato o null para todos." },
  }),
  fn("ver_errores", "Consulta el detalle completo de piezas del piloto con error y publicaciones fallidas de los últimos 14 días.", {
    marca: { type: ["string", "null"], description: "Nombre de la marca o null para todas." },
  }),
  fn("ver_marca", "Consulta la configuración de una marca: días y horas de publicación, historias, réplica en Facebook, cuentas, web, Drive y un extracto de la esencia.", { marca: brandParam }),
  fn("reintentar_piezas_fallidas", "PROPONE volver a generar todas las piezas futuras del piloto que quedaron con error en una marca. Usa créditos de IA.", { marca: brandParam }),
  fn("pausar_piloto", "PROPONE pausar el piloto automático de una marca. Lo ya programado se sigue publicando.", { marca: brandParam }),
  fn("activar_piloto", "PROPONE activar el piloto automático de una marca. Requiere Instagram conectado y esencia de al menos 20 caracteres.", { marca: brandParam }),
  fn("cambiar_historias", "PROPONE activar o desactivar las historias automáticas de una marca.", {
    marca: brandParam, activar: { type: "boolean", description: "true para activarlas, false para desactivarlas." },
  }),
  fn("cambiar_horario", "PROPONE cambiar la hora de publicación del feed y de las historias de una marca para las piezas que se generen desde ahora.", {
    marca: brandParam,
    hora_feed: { type: ["string", "null"], description: "HH:MM en 24 horas, o null para no cambiarla." },
    hora_historias: { type: ["string", "null"], description: "HH:MM en 24 horas, o null para no cambiarla." },
  }),
  fn("rellenar_huecos", "PROPONE generar las piezas que faltan en los días de publicación de las próximas dos semanas de una marca. Usa créditos de IA.", { marca: brandParam }),
  fn("generar_pieza", "PROPONE que el piloto genere y programe una pieza para una fecha concreta. Usa créditos de IA.", {
    marca: brandParam,
    fecha: { type: "string", description: "AAAA-MM-DD, hora de Bogotá; desde hoy hasta 90 días." },
    formato: { type: "string", enum: ["Imagen", "Historia"] },
  }),
  fn("reprogramar_publicacion", "PROPONE mover una publicación programada o fallida a otra fecha y hora.", {
    publicacion_id: postParam,
    fecha: { type: "string", description: "AAAA-MM-DD, hora de Bogotá." },
    hora: { type: "string", description: "HH:MM en 24 horas, hora de Bogotá." },
  }),
  fn("reintentar_publicacion", "PROPONE volver a publicar en 10 minutos una publicación de Instagram que falló.", { publicacion_id: postParam }),
  fn("cancelar_publicacion", "PROPONE quitar del calendario una publicación que aún no se ha enviado.", { publicacion_id: postParam }),
];

type Brand = {
  id: string; name: string; auto_schedule: number; auto_stories: number; auto_crosspost: number | null; posting_days: string;
  preferred_time: string; story_time: string; essence_length: number; essence: string;
  website_url: string | null; drive_folder_id: string | null;
};
type Post = { id: string; brand: string; media_type: string; media_url: string | null; scheduled_at: string | null; status: string; caption: string; job_status: string | null; last_error: string | null };
export type ActionProposal = { type: ActionType; params: Record<string, unknown>; summary: string; cost: string | null };
export type ActionContext = { configReady: boolean; launchAgent?: () => Promise<void> };

/** Clave de comparación: sin tildes, mayúsculas, espacios ni signos ("D’Neyla" = "dneyla"). */
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const isTime = (value: unknown): value is string => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const toIso = (date: string, time: string) => new Date(`${date}T${time}:00-05:00`).toISOString();
const localDateOf = (at: string) => new Date(Date.parse(at) - 5 * 3_600_000).toISOString().slice(0, 10);
const bogotaTime = (at: string) => new Date(Date.parse(at) - 5 * 3_600_000).toISOString().slice(11, 16);
export const describeMoment = (at: string) => new Intl.DateTimeFormat("es-CO", {
  timeZone: "America/Bogota", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit",
}).format(new Date(at));
const describeDay = (date: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${date}T12:00:00Z`));
const formatName = (format: string) => format === "Historia" ? "historia" : format === "Reel" ? "reel" : "publicación de feed";
const readDays = (value: string) => { try { const days = JSON.parse(value); return Array.isArray(days) ? days.filter((day): day is number => Number.isInteger(day)) : []; } catch { return []; } };

async function loadBrands(db: D1Database, ownerId: string) {
  return (await db.prepare(`SELECT id, name, auto_schedule, auto_stories, auto_crosspost, posting_days, preferred_time, story_time,
    length(trim(brand_essence)) AS essence_length, substr(trim(brand_essence), 1, 400) AS essence, website_url, drive_folder_id
    FROM brand_registry WHERE owner_id = ? AND active = 1`).bind(ownerId).all<Brand>()).results ?? [];
}

/** Busca la marca por nombre sin distinguir mayúsculas, tildes ni tipo de apóstrofo. */
export async function findBrand(db: D1Database, ownerId: string, name: unknown): Promise<Brand | string> {
  if (typeof name !== "string" || !name.trim()) return "Indica el nombre de la marca.";
  const brands = await loadBrands(db, ownerId);
  const wanted = normalize(name);
  const exact = brands.find(brand => normalize(brand.name) === wanted);
  if (exact) return exact;
  const partial = wanted.length >= 3 ? brands.filter(brand => normalize(brand.name).includes(wanted)) : [];
  if (partial.length === 1) return partial[0];
  return `No encontré una marca activa llamada "${name}". Marcas activas: ${brands.map(brand => brand.name).join(", ") || "ninguna"}.`;
}

async function loadPost(db: D1Database, ownerId: string, id: unknown): Promise<Post | string> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return "El id de la publicación no es válido. Consúltalo con ver_publicaciones.";
  const post = await db.prepare(`SELECT p.id, p.brand, p.media_type, p.media_url, p.scheduled_at, p.status, substr(p.caption, 1, 90) AS caption,
    j.status AS job_status, j.last_error FROM posts p LEFT JOIN instagram_publish_jobs j ON j.post_id = p.id WHERE p.id = ? AND p.owner_id = ?`)
    .bind(id, ownerId).first<Post>();
  return post ?? "No encontré esa publicación.";
}
const postLabel = (post: Post) => `${formatName(post.media_type)} de ${post.brand}${post.scheduled_at ? ` del ${describeMoment(post.scheduled_at)}` : ""}${post.caption ? ` ("${post.caption.replace(/\s+/g, " ").trim().slice(0, 60)}…")` : ""}`;
const locked = (post: Post) => post.status === "published" || ["processing", "publishing", "published"].includes(post.job_status ?? "");

// ---------- Consultas ----------

export async function runReadTool(db: D1Database, ownerId: string, name: ReadTool, args: Record<string, unknown>, now = Date.now()): Promise<unknown> {
  if (name === "ver_marca") {
    const brand = await findBrand(db, ownerId, args.marca);
    if (typeof brand === "string") return { error: brand };
    const [instagram, facebook] = await Promise.all([
      db.prepare("SELECT username, token_expires_at FROM instagram_accounts WHERE owner_id = ? AND brand = ?").bind(ownerId, brand.name).first<{ username: string; token_expires_at: number }>().catch(() => null),
      db.prepare("SELECT page_name FROM facebook_accounts WHERE owner_id = ? AND brand = ?").bind(ownerId, brand.name).first<{ page_name: string }>().catch(() => null),
    ]);
    return {
      marca: brand.name,
      piloto: brand.auto_schedule === 1 ? "activado" : "apagado",
      historias: brand.auto_stories === 1 ? "activadas" : "desactivadas",
      replicaFacebook: brand.auto_crosspost === 1 ? "activada" : "desactivada",
      diasPublicacion: readDays(brand.posting_days).map(day => WEEKDAYS[day]),
      horaFeed: brand.preferred_time, horaHistorias: brand.story_time,
      instagram: instagram ? `@${instagram.username}` : null,
      accesoInstagramVence: instagram?.token_expires_at ? new Date(instagram.token_expires_at).toISOString() : null,
      facebook: facebook?.page_name ?? null,
      web: brand.website_url || null,
      driveConectado: Boolean(brand.drive_folder_id),
      esencia: { caracteres: brand.essence_length, extracto: brand.essence },
    };
  }
  if (name === "ver_publicaciones") {
    const brand = await findBrand(db, ownerId, args.marca);
    if (typeof brand === "string") return { error: brand };
    if (!isDate(args.desde) || !isDate(args.hasta) || args.hasta < args.desde) return { error: "Usa fechas AAAA-MM-DD con desde ≤ hasta." };
    const to = args.hasta > addDays(args.desde, 30) ? addDays(args.desde, 30) : args.hasta;
    const format = typeof args.formato === "string" ? args.formato : null;
    const rows = (await db.prepare(`SELECT p.id, p.media_type, p.scheduled_at, p.status, substr(p.caption, 1, 200) AS caption,
      j.status AS job_status, j.last_error, j.facebook_status, s.id AS slot_id FROM posts p
      LEFT JOIN instagram_publish_jobs j ON j.post_id = p.id
      LEFT JOIN autopilot_slots s ON s.post_id = p.id AND s.owner_id = p.owner_id
      WHERE p.owner_id = ? AND p.brand = ? AND p.scheduled_at >= ? AND p.scheduled_at < ? AND (? IS NULL OR p.media_type = ?)
      ORDER BY p.scheduled_at LIMIT 80`)
      .bind(ownerId, brand.name, toIso(args.desde, "00:00"), toIso(addDays(to, 1), "00:00"), format, format)
      .all<{ id: string; media_type: string; scheduled_at: string; status: string; caption: string; job_status: string | null; last_error: string | null; facebook_status: string | null; slot_id: string | null }>()).results ?? [];
    return {
      marca: brand.name, desde: args.desde, hasta: to, total: rows.length,
      publicaciones: rows.map(row => ({
        id: row.id, fecha: localDateOf(row.scheduled_at), hora: bogotaTime(row.scheduled_at), formato: row.media_type,
        estado: row.job_status === "published" ? "publicada" : row.job_status === "failed" ? "falló" : ["processing", "publishing"].includes(row.job_status ?? "") ? "publicándose"
          : row.status === "draft" ? "borrador" : Date.parse(row.scheduled_at) < now ? "pendiente de publicar" : "programada",
        error: row.job_status === "failed" ? (row.last_error ?? "").slice(0, 300) : null,
        facebook: row.facebook_status ?? null,
        origen: row.slot_id ? "piloto automático" : "manual",
        copy: row.caption.replace(/\s+/g, " ").trim(),
      })),
    };
  }
  // ver_errores
  let brandName: string | null = null;
  let brandId: string | null = null;
  if (typeof args.marca === "string" && args.marca.trim()) {
    const brand = await findBrand(db, ownerId, args.marca);
    if (typeof brand === "string") return { error: brand };
    brandName = brand.name; brandId = brand.id;
  }
  const since = now - 14 * TOOL_DAY_MS;
  const [slots, jobs] = await Promise.all([
    db.prepare(`SELECT b.name AS marca, s.local_date, s.media_type, s.attempts, s.last_error FROM autopilot_slots s
      JOIN brand_registry b ON b.id = s.brand_id AND b.owner_id = s.owner_id
      WHERE s.owner_id = ? AND s.status = 'failed' AND s.local_date >= ? AND (? IS NULL OR s.brand_id = ?) ORDER BY s.local_date LIMIT 40`)
      .bind(ownerId, localDate(now), brandId, brandId).all<{ marca: string; local_date: string; media_type: string; attempts: number; last_error: string | null }>(),
    db.prepare(`SELECT p.id, p.brand, p.media_type, p.scheduled_at, j.status, j.last_error, j.facebook_status, j.facebook_error, j.updated_at
      FROM instagram_publish_jobs j JOIN posts p ON p.id = j.post_id
      WHERE j.owner_id = ? AND (j.status = 'failed' OR j.facebook_status = 'failed') AND j.updated_at >= ? AND (? IS NULL OR p.brand = ?)
      ORDER BY j.updated_at DESC LIMIT 30`)
      .bind(ownerId, since, brandName, brandName).all<{ id: string; brand: string; media_type: string; scheduled_at: string; status: string; last_error: string | null; facebook_status: string | null; facebook_error: string | null; updated_at: number }>(),
  ]);
  return {
    piezasConError: (slots.results ?? []).map(row => ({ marca: row.marca, fecha: row.local_date, formato: row.media_type, intentos: row.attempts, error: (row.last_error ?? "").slice(0, 400) })),
    publicacionesFallidas: (jobs.results ?? []).map(row => ({
      id: row.id, marca: row.brand, formato: row.media_type, programadaPara: row.scheduled_at,
      instagram: row.status === "failed" ? (row.last_error ?? "falló").slice(0, 400) : row.status,
      facebook: row.facebook_status === "failed" ? (row.facebook_error ?? "falló").slice(0, 300) : row.facebook_status,
    })),
  };
}

// ---------- Huecos y piezas ----------

type PieceTarget = { date: string; format: "Imagen" | "Historia" };
type PiecePlan = { create: PieceTarget[]; reset: Array<PieceTarget & { slotId: string }>; skipped: string[] };

async function planPieces(db: D1Database, ownerId: string, brand: Brand, targets: PieceTarget[], now: number): Promise<PiecePlan> {
  const plan: PiecePlan = { create: [], reset: [], skipped: [] };
  if (!targets.length) return plan;
  const dates = targets.map(target => target.date).sort();
  const slots = (await db.prepare(`SELECT s.id, s.local_date, s.media_type, s.status, p.id AS post FROM autopilot_slots s
    LEFT JOIN posts p ON p.id = s.post_id WHERE s.owner_id = ? AND s.brand_id = ? AND s.local_date >= ? AND s.local_date <= ?`)
    .bind(ownerId, brand.id, dates[0], dates.at(-1)).all<{ id: string; local_date: string; media_type: string; status: string; post: string | null }>()).results ?? [];
  for (const target of targets) {
    const time = target.format === "Historia" ? brand.story_time : brand.preferred_time;
    if (Date.parse(toIso(target.date, time)) < now + 20 * 60_000) { plan.skipped.push(`${target.date} ${target.format}: su hora ya pasó o está muy cerca`); continue; }
    const slot = slots.find(item => item.local_date === target.date && item.media_type === target.format);
    if (!slot) plan.create.push(target);
    else if (["pending", "processing"].includes(slot.status)) plan.skipped.push(`${target.date} ${target.format}: ya está en cola`);
    else if (slot.status === "failed" || !slot.post) plan.reset.push({ ...target, slotId: slot.id });
    else plan.skipped.push(`${target.date} ${target.format}: ya tiene pieza`);
  }
  return plan;
}

async function gapTargets(db: D1Database, ownerId: string, brand: Brand, now: number): Promise<PieceTarget[]> {
  const start = addDays(localDate(now), 1);
  const end = addDays(start, 13);
  const posts = (await db.prepare(`SELECT media_type, scheduled_at FROM posts WHERE owner_id = ? AND brand = ? AND status = 'scheduled'
    AND scheduled_at >= ? AND scheduled_at < ?`).bind(ownerId, brand.name, toIso(start, "00:00"), toIso(addDays(end, 1), "00:00"))
    .all<{ media_type: string; scheduled_at: string }>()).results ?? [];
  const covered = new Set(posts.map(post => `${localDateOf(post.scheduled_at)}|${post.media_type === "Historia" ? "Historia" : "Imagen"}`));
  const days = readDays(brand.posting_days);
  const targets: PieceTarget[] = [];
  for (let offset = 0; offset < 14; offset++) {
    const date = addDays(start, offset);
    if (!days.includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
    for (const format of (brand.auto_stories === 1 ? ["Imagen", "Historia"] : ["Imagen"]) as Array<PieceTarget["format"]>) {
      if (!covered.has(`${date}|${format}`)) targets.push({ date, format });
    }
  }
  return targets;
}

async function applyPlan(db: D1Database, ownerId: string, brand: Brand, plan: PiecePlan, now: number) {
  const cycle = await db.prepare("SELECT id FROM autopilot_cycles WHERE owner_id = ? AND brand_id = ? ORDER BY end_date DESC LIMIT 1")
    .bind(ownerId, brand.id).first<{ id: string }>();
  const objectives = ["Reconocimiento", "Educación", "Comunidad", "Ventas"];
  const statements = [
    ...plan.create.map(target => {
      const epoch = Date.parse(`${target.date}T00:00:00Z`);
      const objective = objectives[(Math.floor(epoch / TOOL_DAY_MS) + (target.format === "Historia" ? 1 : 0)) % objectives.length];
      return db.prepare(`INSERT INTO autopilot_slots (id, cycle_id, owner_id, brand_id, local_date, media_type, scheduled_at, objective, status, attempts, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?) ON CONFLICT(owner_id, brand_id, local_date, media_type) DO NOTHING`)
        .bind(crypto.randomUUID(), cycle?.id ?? `jefe:${brand.id}`, ownerId, brand.id, target.date, target.format,
          toIso(target.date, target.format === "Historia" ? brand.story_time : brand.preferred_time), objective, now);
    }),
    ...plan.reset.map(target => db.prepare(`UPDATE autopilot_slots SET status = 'pending', attempts = 0, claim_id = NULL, post_id = NULL,
      last_error = NULL, scheduled_at = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('failed', 'completed', 'skipped')`)
      .bind(toIso(target.date, target.format === "Historia" ? brand.story_time : brand.preferred_time), now, target.slotId, ownerId)),
  ];
  if (!statements.length) return 0;
  const results = await db.batch(statements);
  return results.reduce((total, result) => total + (result.meta?.changes ?? 0), 0);
}

// ---------- Acciones: proponer ----------

const autopilotReady = (brand: Brand) => brand.auto_schedule === 1 ? null : `El piloto de ${brand.name} está apagado. Propón primero activar_piloto.`;

export async function prepareAction(db: D1Database, ownerId: string, type: ActionType, args: Record<string, unknown>, now = Date.now()): Promise<ActionProposal | { error: string }> {
  if (["reprogramar_publicacion", "reintentar_publicacion", "cancelar_publicacion"].includes(type)) {
    const post = await loadPost(db, ownerId, args.publicacion_id);
    if (typeof post === "string") return { error: post };
    if (locked(post)) return { error: "Esa publicación ya se envió o se está enviando; no se puede cambiar." };
    if (type === "cancelar_publicacion") return { type, params: { postId: post.id }, cost: null, summary: `Quitar del calendario la ${postLabel(post)}.` };
    if (type === "reintentar_publicacion") {
      if (post.job_status !== "failed") return { error: "Esa publicación no tiene un intento fallido. Para moverla usa reprogramar_publicacion." };
      if (!post.media_url) return { error: "La publicación no tiene archivo; no se puede reintentar." };
      return { type, params: { postId: post.id }, cost: null, summary: `Volver a publicar en 10 minutos la ${postLabel(post)}, que falló${post.last_error ? `: ${post.last_error.slice(0, 120)}` : ""}.` };
    }
    if (!isDate(args.fecha) || !isTime(args.hora)) return { error: "Indica fecha AAAA-MM-DD y hora HH:MM." };
    const at = toIso(args.fecha, args.hora);
    if (Date.parse(at) < now + 5 * 60_000) return { error: "La nueva hora debe ser al menos 5 minutos en el futuro." };
    if (!post.media_url) return { error: "La publicación no tiene archivo; no se puede programar." };
    return { type, params: { postId: post.id, at }, cost: null, summary: `Mover la ${postLabel(post)} al ${describeMoment(at)}.` };
  }

  const brand = await findBrand(db, ownerId, args.marca);
  if (typeof brand === "string") return { error: brand };
  switch (type) {
    case "reintentar_piezas_fallidas": {
      const blocked = autopilotReady(brand);
      if (blocked) return { error: blocked };
      const failed = await db.prepare("SELECT COUNT(*) AS total FROM autopilot_slots WHERE owner_id = ? AND brand_id = ? AND status = 'failed' AND post_id IS NULL AND scheduled_at > ?")
        .bind(ownerId, brand.id, new Date(now + 15 * 60_000).toISOString()).first<{ total: number }>();
      if (!failed?.total) return { error: `${brand.name} no tiene piezas futuras con error para reintentar.` };
      return { type, params: { brandId: brand.id }, cost: `Usa créditos de IA para ${failed.total} pieza(s).`, summary: `Volver a generar ${failed.total} pieza(s) con error de ${brand.name}.` };
    }
    case "pausar_piloto":
      if (brand.auto_schedule !== 1) return { error: `El piloto de ${brand.name} ya está apagado.` };
      return { type, params: { brandId: brand.id }, cost: null, summary: `Pausar el piloto automático de ${brand.name}. Deja de generar piezas nuevas; lo ya programado se sigue publicando.` };
    case "activar_piloto": {
      if (brand.auto_schedule === 1) return { error: `El piloto de ${brand.name} ya está activado.` };
      if (brand.essence_length < 20) return { error: `La esencia de ${brand.name} tiene menos de 20 caracteres. David debe completarla en Gestionar marcas.` };
      const account = await db.prepare("SELECT username FROM instagram_accounts WHERE owner_id = ? AND brand = ?").bind(ownerId, brand.name).first<{ username: string }>();
      if (!account) return { error: `${brand.name} no tiene Instagram conectado. David debe conectarlo en Gestionar marcas.` };
      return { type, params: { brandId: brand.id }, cost: "Empezará a generar contenido con créditos de IA.", summary: `Activar el piloto automático de ${brand.name} para @${account.username}.` };
    }
    case "cambiar_historias": {
      if (typeof args.activar !== "boolean") return { error: "Indica si se activan (true) o desactivan (false)." };
      if ((brand.auto_stories === 1) === args.activar) return { error: `Las historias de ${brand.name} ya están ${args.activar ? "activadas" : "desactivadas"}.` };
      return { type, params: { brandId: brand.id, enabled: args.activar }, cost: args.activar ? "Las historias nuevas usan créditos de IA." : null,
        summary: `${args.activar ? "Activar" : "Desactivar"} las historias automáticas de ${brand.name}.` };
    }
    case "cambiar_horario": {
      const feed = args.hora_feed ?? null;
      const story = args.hora_historias ?? null;
      if ((feed !== null && !isTime(feed)) || (story !== null && !isTime(story)) || (feed === null && story === null)) return { error: "Indica hora_feed u hora_historias en formato HH:MM." };
      const parts = [feed ? `feed a las ${feed}` : "", story ? `historias a las ${story}` : ""].filter(Boolean).join(" y ");
      return { type, params: { brandId: brand.id, feed, story }, cost: null, summary: `Publicar ${parts} (hora de Bogotá) en las piezas nuevas de ${brand.name}. Lo ya programado conserva su hora.` };
    }
    case "rellenar_huecos": {
      const blocked = autopilotReady(brand);
      if (blocked) return { error: blocked };
      const plan = await planPieces(db, ownerId, brand, await gapTargets(db, ownerId, brand, now), now);
      const total = plan.create.length + plan.reset.length;
      if (!total) return { error: `${brand.name} no tiene huecos que se puedan rellenar en las próximas dos semanas${plan.skipped.length ? ` (${plan.skipped.length} ya en cola o con pieza)` : ""}.` };
      if (total > MAX_PIECES) return { error: `Hay ${total} huecos; el máximo por acción es ${MAX_PIECES}. Propón generar_pieza para fechas concretas.` };
      const first = [...plan.create, ...plan.reset].map(target => target.date).sort()[0];
      return { type, params: { brandId: brand.id }, cost: `Usa créditos de IA para ${total} pieza(s).`, summary: `Generar ${total} pieza(s) que faltan en ${brand.name} desde el ${describeDay(first)}.` };
    }
    case "generar_pieza": {
      const blocked = autopilotReady(brand);
      if (blocked) return { error: blocked };
      if (!isDate(args.fecha) || args.fecha < localDate(now) || args.fecha > addDays(localDate(now), 90)) return { error: "La fecha debe ser AAAA-MM-DD entre hoy y 90 días." };
      const format = args.formato === "Historia" ? "Historia" : "Imagen";
      if (format === "Historia" && brand.auto_stories !== 1) return { error: `Las historias de ${brand.name} están desactivadas. Propón primero cambiar_historias.` };
      const plan = await planPieces(db, ownerId, brand, [{ date: args.fecha, format }], now);
      if (!plan.create.length && !plan.reset.length) return { error: `No se puede: ${plan.skipped[0] ?? "ya existe"}.` };
      const time = format === "Historia" ? brand.story_time : brand.preferred_time;
      return { type, params: { brandId: brand.id, date: args.fecha, format }, cost: "Usa créditos de IA para 1 pieza.",
        summary: `Generar una ${formatName(format)} de ${brand.name} para el ${describeDay(args.fecha)} a las ${time}.` };
    }
  }
  return { error: "Acción no disponible." };
}

// ---------- Acciones: ejecutar tras la confirmación ----------

export async function executeAction(db: D1Database, ownerId: string, type: ActionType, params: Record<string, unknown>, context: ActionContext, now = Date.now()): Promise<string> {
  if (type === "cancelar_publicacion" || type === "reprogramar_publicacion" || type === "reintentar_publicacion") {
    const post = await loadPost(db, ownerId, params.postId);
    if (typeof post === "string") throw new Error(post);
    if (locked(post)) throw new Error("La publicación ya se envió o se está enviando.");
    const guard = "NOT EXISTS (SELECT 1 FROM instagram_publish_jobs WHERE post_id = ? AND status IN ('processing','publishing','published'))";
    if (type === "cancelar_publicacion") {
      const results = await db.batch([
        db.prepare("DELETE FROM instagram_publish_jobs WHERE post_id = ? AND status IN ('pending', 'failed')").bind(post.id),
        db.prepare(`DELETE FROM posts WHERE id = ? AND owner_id = ? AND ${guard}`).bind(post.id, ownerId, post.id),
      ]);
      if (results[1]?.meta?.changes !== 1) throw new Error("La publicación empezó a enviarse antes de cancelarla.");
      return "Publicación quitada del calendario.";
    }
    if (type === "reintentar_publicacion" && post.job_status !== "failed") throw new Error("La publicación ya no tiene un intento fallido.");
    const at = type === "reintentar_publicacion" ? new Date(now + 10 * 60_000).toISOString() : String(params.at);
    if (!Number.isFinite(Date.parse(at)) || Date.parse(at) < now + 60_000) throw new Error("La hora elegida ya pasó. Pide al jefe una nueva propuesta.");
    if (!post.media_url) throw new Error("La publicación no tiene archivo.");
    const results = await db.batch([
      db.prepare("DELETE FROM instagram_publish_jobs WHERE post_id = ? AND owner_id = ? AND status IN ('pending', 'failed')").bind(post.id, ownerId),
      db.prepare(`UPDATE posts SET scheduled_at = ?, status = 'scheduled' WHERE id = ? AND owner_id = ? AND status IN ('draft', 'scheduled') AND ${guard}`)
        .bind(at, post.id, ownerId, post.id),
    ]);
    if (results[1]?.meta?.changes !== 1) throw new Error("La publicación cambió mientras tanto. Actualiza y vuelve a preguntar.");
    return `Programada para el ${describeMoment(at)}.`;
  }

  const brand = (await loadBrands(db, ownerId)).find(item => item.id === params.brandId);
  if (!brand) throw new Error("La marca ya no está activa.");
  const update = (sql: string, ...values: unknown[]) => db.prepare(`UPDATE brand_registry SET ${sql} WHERE id = ? AND owner_id = ? AND active = 1`).bind(...values, brand.id, ownerId).run();
  switch (type) {
    case "reintentar_piezas_fallidas": {
      if (brand.auto_schedule !== 1) throw new Error(`El piloto de ${brand.name} está apagado.`);
      const retried = await retryFailedSlots(db, ownerId, brand.id, now);
      if (!retried) throw new Error("Ya no hay piezas con error para reintentar.");
      await context.launchAgent?.().catch(() => {});
      return `${retried} pieza(s) en cola para generarse de nuevo.`;
    }
    case "pausar_piloto":
      await update("auto_schedule = 0");
      return `Piloto de ${brand.name} pausado.`;
    case "activar_piloto": {
      if (brand.essence_length < 20) throw new Error("La esencia de marca tiene menos de 20 caracteres.");
      const account = await db.prepare("SELECT brand FROM instagram_accounts WHERE owner_id = ? AND brand = ?").bind(ownerId, brand.name).first();
      if (!account) throw new Error("Conecta primero Instagram para esta marca.");
      if (!context.configReady) throw new Error("Falta configuración del servidor (IA, R2, SITE_ORIGIN, CRON_SECRET o cifrado de Instagram).");
      await update("auto_schedule = 1");
      await context.launchAgent?.().catch(() => {});
      return `Piloto de ${brand.name} activado. Empezará a preparar el calendario en el próximo minuto.`;
    }
    case "cambiar_historias":
      await update("auto_stories = ?", params.enabled ? 1 : 0);
      return `Historias automáticas de ${brand.name} ${params.enabled ? "activadas" : "desactivadas"}.`;
    case "cambiar_horario": {
      const sets: string[] = [];
      const values: unknown[] = [];
      if (isTime(params.feed)) { sets.push("preferred_time = ?"); values.push(params.feed); }
      if (isTime(params.story)) { sets.push("story_time = ?"); values.push(params.story); }
      if (!sets.length) throw new Error("No hay horario para cambiar.");
      await update(sets.join(", "), ...values);
      return `Horario de ${brand.name} actualizado para las piezas nuevas.`;
    }
    case "rellenar_huecos":
    case "generar_pieza": {
      if (brand.auto_schedule !== 1) throw new Error(`El piloto de ${brand.name} está apagado.`);
      const targets = type === "rellenar_huecos" ? await gapTargets(db, ownerId, brand, now)
        : [{ date: String(params.date), format: params.format === "Historia" ? "Historia" as const : "Imagen" as const }];
      const plan = await planPieces(db, ownerId, brand, targets, now);
      if (plan.create.length + plan.reset.length > MAX_PIECES) throw new Error(`Hay más de ${MAX_PIECES} piezas por generar; pide fechas concretas.`);
      const queued = await applyPlan(db, ownerId, brand, plan, now);
      if (!queued) throw new Error(plan.skipped[0] ? `No hubo nada que generar: ${plan.skipped[0]}.` : "No hubo nada que generar.");
      await context.launchAgent?.().catch(() => {});
      return `${queued} pieza(s) en cola. El piloto las genera y programa en los próximos minutos.`;
    }
  }
  throw new Error("Acción no disponible.");
}

/** Reparación automática: reintenta piezas con error salvo las que fallaron por falta de créditos. */
export async function autoRepair(db: D1Database, ownerId: string, now = Date.now()) {
  const rows = (await db.prepare(`SELECT b.id, b.name, s.last_error FROM autopilot_slots s
    JOIN brand_registry b ON b.id = s.brand_id AND b.owner_id = s.owner_id
    WHERE s.owner_id = ? AND s.status = 'failed' AND s.post_id IS NULL AND s.scheduled_at > ? AND b.active = 1 AND b.auto_schedule = 1`)
    .bind(ownerId, new Date(now + 15 * 60_000).toISOString()).all<{ id: string; name: string; last_error: string | null }>()).results ?? [];
  if (rows.some(row => /cr[eé]ditos?|credit|quota/i.test(row.last_error ?? ""))) return { repaired: [] as Array<{ brand: string; pieces: number }>, skippedForCredits: true };
  const repaired: Array<{ brand: string; pieces: number }> = [];
  for (const brand of new Map(rows.map(row => [row.id, row.name]))) {
    const pieces = await retryFailedSlots(db, ownerId, brand[0], now);
    if (pieces) repaired.push({ brand: brand[1], pieces });
  }
  return { repaired, skippedForCredits: false };
}
