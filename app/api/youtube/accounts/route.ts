import { decryptInstagramToken } from "@/lib/meta";
import { youtubeAccount, youtubeDb, youtubeMissing } from "@/lib/youtube";

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  try {
    const db = await youtubeDb();
    const result = await db.prepare("SELECT brand_id AS brandId, channel_id AS channelId, title, refresh_expires AS expiresAt FROM youtube_accounts WHERE owner_id = ? AND active = 1").bind(ownerId).all();
    return Response.json({ accounts: result.results ?? [], missing: youtubeMissing() }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    console.error("Unable to load YouTube accounts", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudieron consultar los canales de YouTube." }, { status: 503 });
  }
}

/** Desconecta el canal: revoca el permiso en Google, borra los tokens y cancela lo programado. */
export async function DELETE(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  try {
    const { brandId } = await request.json() as { brandId?: unknown };
    const db = await youtubeDb();
    const account = await youtubeAccount(db, ownerId, String(brandId ?? ""));
    if (!account) return Response.json({ error: "Esta marca no tiene un canal conectado." }, { status: 404 });
    const token = await decryptInstagramToken(account.encrypted_refresh).catch(() => "");
    const revoked = token ? await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }),
    }).then(response => response.ok || response.status === 400, () => false) : true;
    if (!revoked) return Response.json({ error: "Google no confirmó la desconexión. Intenta de nuevo." }, { status: 502 });
    await db.batch([
      db.prepare("DELETE FROM youtube_accounts WHERE id = ? AND owner_id = ?").bind(account.id, ownerId),
      db.prepare("UPDATE youtube_jobs SET status = 'cancelled', updated_at = ? WHERE account_id = ? AND owner_id = ? AND status = 'queued'").bind(Date.now(), account.id, ownerId),
    ]);
    return Response.json({ disconnected: true });
  } catch (error) {
    console.error("Unable to disconnect YouTube", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo desconectar el canal." }, { status: 503 });
  }
}
