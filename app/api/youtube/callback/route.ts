import { encryptInstagramToken } from "@/lib/meta";
import { requestGoogleToken, YOUTUBE_SCOPES, youtubeApi, youtubeCallback, youtubeDb, youtubeOrigin } from "@/lib/youtube";

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  let brandId = "";
  const back = (result: string) => Response.redirect(`${youtubeOrigin()}/?section=youtube&youtube=${result}${brandId ? `&brandId=${encodeURIComponent(brandId)}` : ""}`, 303);
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  if (!state || state.length > 160) return back("invalid_state");
  try {
    const db = await youtubeDb();
    const saved = await db.prepare("DELETE FROM youtube_oauth_states WHERE state = ? AND owner_id = ? AND expires_at > ? RETURNING brand_id").bind(state, ownerId, Date.now()).first<{ brand_id: string }>();
    if (!saved) return back("invalid_state");
    brandId = saved.brand_id;
    if (params.has("error")) return back("cancelled");
    const code = params.get("code");
    if (!code || code.length > 4096) return back("connection_error");
    const token = await requestGoogleToken({ code, grant_type: "authorization_code", redirect_uri: youtubeCallback() });
    // Google permite desmarcar permisos en su pantalla: sin los dos no se puede publicar ni confirmar.
    if (!token.refresh_token || YOUTUBE_SCOPES.some(scope => !(token.scope ?? "").split(" ").includes(scope))) return back("missing_scope");
    const { items } = await youtubeApi<{ items?: Array<{ id: string; snippet?: { title?: string } }> }>("channels?part=snippet&mine=true", token.access_token);
    const channel = items?.[0];
    if (!channel?.id) return back("no_channel");
    const other = await db.prepare("SELECT id FROM youtube_accounts WHERE owner_id = ? AND channel_id = ? AND brand_id != ? AND active = 1").bind(ownerId, channel.id, brandId).first();
    if (other) return back("channel_taken");
    const now = Date.now();
    await db.batch([
      // Cambiar de canal cancela lo que estaba programado para el canal anterior.
      db.prepare("UPDATE youtube_jobs SET status = 'cancelled', updated_at = ? WHERE owner_id = ? AND brand_id = ? AND channel_id != ? AND status = 'queued'").bind(now, ownerId, brandId, channel.id),
      db.prepare(`INSERT INTO youtube_accounts (id, owner_id, brand_id, channel_id, title, encrypted_access, encrypted_refresh, access_expires, refresh_expires, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, brand_id) DO UPDATE SET channel_id = excluded.channel_id, title = excluded.title,
        encrypted_access = excluded.encrypted_access, encrypted_refresh = excluded.encrypted_refresh, access_expires = excluded.access_expires,
        refresh_expires = excluded.refresh_expires, active = 1, updated_at = excluded.updated_at`)
        .bind(crypto.randomUUID(), ownerId, brandId, channel.id, channel.snippet?.title?.slice(0, 120) || "Canal de YouTube", await encryptInstagramToken(token.access_token),
          await encryptInstagramToken(token.refresh_token), now + token.expires_in * 1000, token.refresh_token_expires_in ? now + token.refresh_token_expires_in * 1000 : null, now),
    ]);
    return back("connected");
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error("YouTube connection failed", message.slice(0, 220));
    return back(/Data API/.test(message) ? "api_disabled" : /no tiene un canal/.test(message) ? "no_channel" : "connection_error");
  }
}
