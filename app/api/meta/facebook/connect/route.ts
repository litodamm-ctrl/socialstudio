import { env } from "@/lib/runtime";
import { ensureDefaultBrands, isActiveBrand } from "@/lib/brands";
import { ensureFacebookTables, facebookAppCredentials } from "@/lib/facebook";
import { metaHomeUrl, randomUrlSafe } from "@/lib/meta";

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para conectar Facebook." }, { status: 401 });
  const credentials = facebookAppCredentials();
  if (!env.DB || !credentials) return Response.redirect(metaHomeUrl("facebook_config_missing"), 303);
  // Sin marca se vinculan de una vez todas las cuentas de Instagram que tengan su Página de Facebook.
  const brand = new URL(request.url).searchParams.get("brand") ?? "";
  try {
    await ensureDefaultBrands(env.DB, ownerId);
    await ensureFacebookTables(env.DB);
    if (brand && !(await isActiveBrand(env.DB, ownerId, brand))) return Response.json({ error: "Elige una marca disponible." }, { status: 400 });
    const state = randomUrlSafe();
    const now = Date.now();
    await env.DB.prepare("DELETE FROM facebook_oauth_states WHERE expires_at <= ?").bind(now).run();
    await env.DB.prepare("INSERT INTO facebook_oauth_states (state, owner_id, brand, expires_at, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(state, ownerId, brand, now + 10 * 60_000, now).run();
    const callback = new URL("/api/meta/facebook/callback", request.url).toString();
    const version = env.META_GRAPH_VERSION || "v26.0";
    const authorize = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
    authorize.searchParams.set("client_id", credentials.appId);
    authorize.searchParams.set("redirect_uri", callback);
    authorize.searchParams.set("response_type", "code");
    // Las apps de tipo empresa usan una configuración de "Facebook Login for Business" en lugar de la lista de permisos.
    if (credentials.configId) authorize.searchParams.set("config_id", credentials.configId);
    else authorize.searchParams.set("scope", "pages_show_list,pages_read_engagement,pages_manage_posts,read_insights,business_management,instagram_basic");
    authorize.searchParams.set("state", state);
    return Response.redirect(authorize.toString(), 302);
  } catch (error) {
    console.error("Unable to start Facebook Page authorization", error instanceof Error ? error.message : "unknown error");
    return Response.redirect(metaHomeUrl("facebook_connect_failed"), 303);
  }
}
