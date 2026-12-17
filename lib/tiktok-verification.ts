// Archivos de verificación de TikTok for Developers (Production y Sandbox piden uno distinto).
// TIKTOK_VERIFICATION_FILE admite varios nombres separados por comas. El contenido sigue el
// formato fijo de TikTok y se deriva del nombre; TIKTOK_VERIFICATION_CONTENT solo se usa si hay un único archivo.
const FILE_PATTERN = /^tiktok([A-Za-z0-9_-]+)\.txt$/;

export function tiktokVerificationFiles(raw = process.env.TIKTOK_VERIFICATION_FILE ?? "") {
  return raw.split(",").map((name) => name.trim()).filter((name) => FILE_PATTERN.test(name));
}

export function tiktokVerificationContent(name: string, raw = process.env.TIKTOK_VERIFICATION_FILE ?? "", override = process.env.TIKTOK_VERIFICATION_CONTENT ?? "") {
  const files = tiktokVerificationFiles(raw);
  if (!files.includes(name)) return null;
  if (files.length === 1 && override.trim()) return override.trim();
  const id = FILE_PATTERN.exec(name)?.[1];
  return id ? `tiktok-developers-site-verification=${id}` : null;
}
