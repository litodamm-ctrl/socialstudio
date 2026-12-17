// Reglas de YouTube Shorts que comparten el servidor y la pantalla.
export type YouTubePrivacy = "public" | "unlisted" | "private";
export type YouTubePostOptions = {
  title: string;
  description: string;
  privacy: YouTubePrivacy;
  madeForKids: boolean;
  synthetic: boolean;
  scheduledAt: string;
};
export type YouTubeJobStatus = "queued" | "uploading" | "processing" | "published" | "failed" | "uncertain" | "cancelled";

export const TITLE_LIMIT = 100;
export const DESCRIPTION_LIMIT = 5000;
export const MAX_DAYS_AHEAD = 90;
export const PRIVACY_LABELS: Record<YouTubePrivacy, string> = { public: "Público", unlisted: "Oculto (solo con el enlace)", private: "Privado" };
const DAY = 86_400_000;

/** YouTube rechaza los signos < y > en el título y la descripción. */
const clean = (value: string) => value.replace(/[<>]/g, "").trim();

/** Primera frase del texto de Instagram, sin etiquetas, recortada en una palabra completa. */
export function suggestTitle(caption: string, brand: string) {
  const line = caption.split(/\r?\n/).map(value => clean(value.replace(/(^|\s)[#@][\p{L}\p{N}_.]+/gu, " ").replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " "))).find(value => /[\p{L}\p{N}]/u.test(value));
  if (!line) return clean(brand).slice(0, TITLE_LIMIT);
  const sentence = line.match(/^.{12,}?[.!?…](?=\s|$)/u)?.[0] ?? line;
  const title = sentence.replace(/(?<!\.)\.$/, "");
  if (title.length <= TITLE_LIMIT) return title;
  const cut = title.slice(0, TITLE_LIMIT - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).replace(/[\s,;:–-]+$/, "")}…`;
}

export function suggestDescription(caption: string) { return clean(caption).slice(0, DESCRIPTION_LIMIT); }

export function validateYouTubePost(raw: Record<string, unknown>, now = Date.now()): YouTubePostOptions {
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  if (!title || title.length > TITLE_LIMIT) throw new Error(`Escribe un título de hasta ${TITLE_LIMIT} caracteres.`);
  // El límite de YouTube se aplica en bytes: las tildes y los emojis ocupan más de uno.
  if (description.length > DESCRIPTION_LIMIT || new TextEncoder().encode(description).length > DESCRIPTION_LIMIT) throw new Error("La descripción es demasiado larga para YouTube. Acórtala.");
  if (/[<>]/.test(title + description)) throw new Error("YouTube no admite los signos < y > en el título ni en la descripción.");
  if (raw.privacy !== "public" && raw.privacy !== "unlisted" && raw.privacy !== "private") throw new Error("Elige quién puede ver el video.");
  if (typeof raw.madeForKids !== "boolean") throw new Error("Indica si el video está hecho para niños.");
  const time = Date.parse(typeof raw.scheduledAt === "string" ? raw.scheduledAt : "");
  if (!Number.isFinite(time) || time < now - 120_000 || time > now + MAX_DAYS_AHEAD * DAY) throw new Error(`Elige una fecha futura, dentro de los próximos ${MAX_DAYS_AHEAD} días.`);
  return { title, description, privacy: raw.privacy, madeForKids: raw.madeForKids, synthetic: raw.synthetic === true, scheduledAt: new Date(time).toISOString() };
}

export function videoResource(options: YouTubePostOptions) {
  return {
    snippet: { title: options.title, description: options.description, categoryId: "22" },
    status: { privacyStatus: options.privacy, selfDeclaredMadeForKids: options.madeForKids, containsSyntheticMedia: options.synthetic, embeddable: true },
  };
}

/** YouTube clasifica como Short lo vertical o cuadrado de hasta 3 minutos. Devuelve el motivo si no califica. */
export function notShortReason(media: { width: number; height: number; duration: number }) {
  if (media.width > media.height) return "Es horizontal: YouTube lo publicará como video normal, no como Short.";
  if (media.duration > 180) return "Dura más de 3 minutos: YouTube lo publicará como video normal, no como Short.";
  return "";
}

const ERRORS: Record<string, string> = {
  quotaExceeded: "Se agotó el cupo diario de subidas de la app en YouTube. Vuelve a programarlo para mañana.",
  uploadLimitExceeded: "El canal llegó a su límite diario de subidas en YouTube. Vuelve a programarlo para mañana.",
  youtubeSignupRequired: "Esta cuenta de Google todavía no tiene un canal de YouTube.",
  accessNotConfigured: "Falta habilitar YouTube Data API v3 en Google Cloud.",
  SERVICE_DISABLED: "Falta habilitar YouTube Data API v3 en Google Cloud.",
  insufficientPermissions: "Reconecta el canal y acepta todos los permisos de YouTube.",
  authError: "La conexión con YouTube venció. Reconecta el canal.",
  invalidTitle: "YouTube rechazó el título. Cámbialo y vuelve a programarlo.",
  invalidDescription: "YouTube rechazó la descripción. Cámbiala y vuelve a programarlo.",
  forbidden: "YouTube no permite subir videos a este canal en este momento.",
};
export function youtubeErrorMessage(reason = "") { return ERRORS[reason] ?? "YouTube no aceptó el video. Revisa el canal y sus permisos."; }

const REJECTIONS: Record<string, string> = {
  duplicate: "YouTube lo rechazó porque ya existe un video igual en el canal.",
  copyright: "YouTube lo rechazó por derechos de autor. Revisa la música del reel.",
  claim: "YouTube lo rechazó por un reclamo de derechos. Revisa la música del reel.",
  length: "YouTube lo rechazó por su duración. Verifica el canal en youtube.com/verify.",
  termsOfUse: "YouTube lo rechazó por incumplir sus condiciones.",
  inappropriate: "YouTube lo rechazó por sus normas de la comunidad.",
  codec: "YouTube no pudo leer el formato del video.",
  conversion: "YouTube no pudo convertir el video.",
  invalidFile: "YouTube no reconoció el archivo como video.",
};
export function rejectionMessage(reason = "") { return REJECTIONS[reason] ?? "YouTube no pudo procesar el video. Revísalo en YouTube Studio."; }

/** Bogotá no cambia de hora: siempre UTC−5. El formato es el de un campo datetime-local. */
export function toBogotaInput(at: number) { return new Date(at - 5 * 3_600_000).toISOString().slice(0, 16); }
export function fromBogotaInput(value: string) { return new Date(`${value}:00-05:00`).toISOString(); }

/**
 * Fecha sugerida: la misma de Instagram si todavía no pasó; si no, el siguiente día libre
 * a las 6:00 p. m. para no soltar varios Shorts juntos.
 */
export function suggestDate(postAt: string | null, taken: string[], now = Date.now()) {
  if (postAt && Date.parse(postAt) > now + 10 * 60_000) return toBogotaInput(Date.parse(postAt));
  const busy = new Set(taken.map(value => value.slice(0, 10)));
  for (let day = 0; ; day++) {
    const date = toBogotaInput(now + day * DAY).slice(0, 10);
    const value = `${date}T18:00`;
    if (!busy.has(date) && Date.parse(fromBogotaInput(value)) > now + 10 * 60_000) return value;
  }
}
