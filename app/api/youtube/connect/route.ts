import { randomUrlSafe } from "@/lib/meta";
import { YOUTUBE_SCOPES, youtubeCallback, youtubeDb, youtubeMissing, youtubeOrigin } from "@/lib/youtube";

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión." }, { status: 401 });
  const back = (result: string) => Response.redirect(`${youtubeOrigin()}/?section=youtube&youtube=${result}`, 303);
  if (youtubeMissing().length) return back("missing_config");
  const brandId = new URL(request.url).searchParams.get("brandId") ?? "";
  try {
    const db = await youtubeDb();
    const brand = await db.prepare("SELECT id FROM brand_registry WHERE owner_id = ? AND id = ? AND active = 1").bind(ownerId, brandId).first();
    if (!brand) return back("connection_error");
    const state = randomUrlSafe();
    await db.prepare("DELETE FROM youtube_oauth_states WHERE expires_at <= ?").bind(Date.now()).run();
    await db.prepare("INSERT INTO youtube_oauth_states (state, owner_id, brand_id, expires_at) VALUES (?, ?, ?, ?)").bind(state, ownerId, brandId, Date.now() + 600_000).run();
    const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    target.search = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: youtubeCallback(), response_type: "code", scope: YOUTUBE_SCOPES.join(" "),
      access_type: "offline", prompt: "consent select_account", state,
    }).toString();
    return Response.redirect(target, 302);
  } catch (error) {
    console.error("Unable to start the YouTube connection", error instanceof Error ? error.message : "unknown error");
    return back("connection_error");
  }
}
