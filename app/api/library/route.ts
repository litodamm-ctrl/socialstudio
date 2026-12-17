import { env } from "@/lib/runtime";
import { ensureDefaultBrands } from "@/lib/brands";
import { listLibrary } from "@/lib/library-store";

export async function GET(request: Request) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para ver la biblioteca." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La biblioteca no está disponible todavía." }, { status: 503 });
  try {
    await ensureDefaultBrands(env.DB, ownerId);
    return Response.json({ assets: await listLibrary(env.DB, ownerId) }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    console.error("Unable to load the library", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo cargar la biblioteca. Intenta de nuevo." }, { status: 503 });
  }
}
