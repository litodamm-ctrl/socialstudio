import { env } from "@/lib/runtime";
import { decryptInstagramToken, encryptInstagramToken, graphUrl, metaHomeUrl } from "@/lib/meta";
import { ensureFacebookTables, facebookAppCredentials, matchPagesToInstagram } from "@/lib/facebook";

type SavedState = { owner_id: string; brand: string };
type OAuthToken = { access_token?: string; expires_in?: number; error?: { message?: string } };
type ManagedPage = { id: string; name: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } };
type ManagedPages = { data?: ManagedPage[]; paging?: { next?: string }; error?: { message?: string } };

export async function GET(request: Request) {
  if (!env.DB) return Response.redirect(metaHomeUrl("storage_unavailable"), 303);
  const callback = new URL(request.url);
  const state = callback.searchParams.get("state");
  if (!state || state.length > 160) return Response.redirect(metaHomeUrl("facebook_invalid_state"), 303);
  let saved: SavedState | null;
  try {
    await ensureFacebookTables(env.DB);
    saved = await env.DB.prepare("DELETE FROM facebook_oauth_states WHERE state = ? AND expires_at > ? RETURNING owner_id, brand")
      .bind(state, Date.now()).first<SavedState>();
  } catch {
    return Response.redirect(metaHomeUrl("storage_unavailable"), 303);
  }
  if (!saved) return Response.redirect(metaHomeUrl("facebook_invalid_state"), 303);
  if (callback.searchParams.has("error")) return Response.redirect(metaHomeUrl("facebook_cancelled"), 303);
  const code = callback.searchParams.get("code");
  const credentials = facebookAppCredentials();
  if (!code || !credentials || !env.INSTAGRAM_TOKEN_ENCRYPTION_KEY) return Response.redirect(metaHomeUrl("facebook_config_missing"), 303);

  try {
    const version = env.META_GRAPH_VERSION || "v26.0";
    const redirectUri = new URL("/api/meta/facebook/callback", request.url).toString();
    const tokenUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", credentials.appId);
    tokenUrl.searchParams.set("client_secret", credentials.appSecret);
    tokenUrl.searchParams.set("redirect_uri", redirectUri);
    tokenUrl.searchParams.set("code", code);
    const shortToken = await fetch(tokenUrl);
    const shortValue = await shortToken.json() as OAuthToken;
    if (!shortToken.ok || !shortValue.access_token) throw new Error(shortValue.error?.message ?? "Facebook no devolvió acceso.");

    const longUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
    longUrl.searchParams.set("grant_type", "fb_exchange_token");
    longUrl.searchParams.set("client_id", credentials.appId);
    longUrl.searchParams.set("client_secret", credentials.appSecret);
    longUrl.searchParams.set("fb_exchange_token", shortValue.access_token);
    const longResponse = await fetch(longUrl);
    const longToken = await longResponse.json() as OAuthToken;
    if (!longResponse.ok || !longToken.access_token) throw new Error(longToken.error?.message ?? "Facebook no pudo prolongar el acceso.");

    const accountRows = await env.DB.prepare("SELECT brand, instagram_user_id, username, encrypted_token FROM instagram_accounts WHERE owner_id = ? AND (? = '' OR brand = ?)")
      .bind(saved.owner_id, saved.brand, saved.brand).all<{ brand: string; instagram_user_id: string; username: string; encrypted_token: string }>();
    const rows = accountRows.results ?? [];
    if (!rows.length) return Response.redirect(metaHomeUrl("facebook_instagram_missing"), 303);

    // Instagram Login guardó el id propio de la app; la Página de Facebook informa el id profesional (user_id).
    const accounts = await Promise.all(rows.map(async row => {
      try {
        const profileUrl = new URL(graphUrl("me"));
        profileUrl.searchParams.set("fields", "user_id,username");
        const response = await fetch(profileUrl, { headers: { Authorization: `Bearer ${await decryptInstagramToken(row.encrypted_token)}` } });
        const profile = await response.json() as { user_id?: string | number; username?: string };
        return { brand: row.brand, instagram_user_id: row.instagram_user_id, username: profile.username || row.username, professional_id: response.ok && profile.user_id ? String(profile.user_id) : "" };
      } catch {
        return { brand: row.brand, instagram_user_id: row.instagram_user_id, username: row.username, professional_id: "" };
      }
    }));

    // Todas las Páginas que administra la persona (Meta las entrega por páginas de resultados).
    // Si Meta no permite leer el usuario de Instagram (falta instagram_basic), se reintenta solo con el id.
    const readPages = async (fields: string) => {
      const found: ManagedPage[] = [];
      const first = new URL(`https://graph.facebook.com/${version}/me/accounts`);
      first.searchParams.set("fields", fields);
      first.searchParams.set("limit", "100");
      first.searchParams.set("access_token", longToken.access_token!);
      let next: string | undefined = first.toString();
      for (let round = 0; next && round < 10; round++) {
        const response = await fetch(next);
        const batch = await response.json() as ManagedPages;
        if (!response.ok) throw new Error(batch.error?.message ?? "No se pudieron consultar las Páginas.");
        found.push(...(batch.data ?? []));
        next = batch.paging?.next;
      }
      return found;
    };
    const pages = await readPages("id,name,access_token,instagram_business_account{id,username}")
      .catch(() => readPages("id,name,access_token,instagram_business_account"));
    const matches = matchPagesToInstagram(pages, accounts);
    if (!matches.length) {
      // Solo conteos, para saber si faltan Páginas, el Instagram vinculado o el id profesional.
      console.error("Facebook Page match failed", JSON.stringify({
        pages: pages.length,
        pagesWithInstagram: pages.filter(page => page.instagram_business_account?.id).length,
        pagesWithToken: pages.filter(page => page.access_token).length,
        accounts: accounts.length,
        accountsWithProfessionalId: accounts.filter(account => account.professional_id).length,
      }));
      return Response.redirect(metaHomeUrl("facebook_page_not_linked"), 303);
    }

    const expiresAt = Date.now() + Math.max(0, Number(longToken.expires_in ?? 60 * 24 * 60 * 60)) * 1000;
    const now = Date.now();
    const statements = [];
    for (const { account, page } of matches) {
      const encrypted = await encryptInstagramToken(page.access_token!);
      statements.push(env.DB.prepare("INSERT INTO facebook_accounts (id, owner_id, brand, page_id, page_name, instagram_user_id, encrypted_page_token, token_expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner_id, brand) DO UPDATE SET page_id = excluded.page_id, page_name = excluded.page_name, instagram_user_id = excluded.instagram_user_id, encrypted_page_token = excluded.encrypted_page_token, token_expires_at = excluded.token_expires_at, updated_at = excluded.updated_at")
        .bind(crypto.randomUUID(), saved.owner_id, account.brand, page.id, page.name, page.instagram_business_account?.id || account.instagram_user_id, encrypted, expiresAt, now, now));
      statements.push(env.DB.prepare("UPDATE brand_registry SET auto_crosspost = 1, updated_at = ? WHERE owner_id = ? AND name = ? AND active = 1")
        .bind(now, saved.owner_id, account.brand));
    }
    await env.DB.batch(statements);
    return Response.redirect(metaHomeUrl((saved.brand || matches.length === accounts.length) ? "facebook_connected" : "facebook_connected_some"), 303);
  } catch (error) {
    console.error("Facebook Page connection failed", error instanceof Error ? error.message.slice(0, 240) : "unknown error");
    return Response.redirect(metaHomeUrl("facebook_connect_failed"), 303);
  }
}
