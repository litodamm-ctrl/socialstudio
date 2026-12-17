import { env } from "@/lib/runtime";
import { assetForPost } from "@/lib/library-media";

export const maxDuration = 60;

/** Copia una foto de la biblioteca como medio de publicación, lista para el formato elegido. */
export async function POST(request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para usar esta foto." }, { status: 401 });
  if (!env.DB || !env.BUCKET) return Response.json({ error: "La biblioteca no está disponible todavía." }, { status: 503 });
  const { id: brandId, assetId } = await context.params;
  let format: unknown;
  try { format = (await request.json() as { format?: unknown }).format; }
  catch { return Response.json({ error: "Elige si la foto es para una publicación o una historia." }, { status: 400 }); }
  if (format !== "Imagen" && format !== "Historia") return Response.json({ error: "Elige si la foto es para una publicación o una historia." }, { status: 400 });
  try {
    const asset = await env.DB.prepare("SELECT object_key, content_type FROM brand_assets WHERE id = ? AND owner_id = ? AND brand_id = ?")
      .bind(assetId, ownerId, brandId).first<{ object_key: string; content_type: string }>();
    if (!asset) return Response.json({ error: "El archivo ya no existe en la biblioteca." }, { status: 404 });
    if (!asset.content_type.startsWith("image/")) return Response.json({ error: "Solo las imágenes se pueden usar en una publicación." }, { status: 415 });
    const object = await env.BUCKET.get(asset.object_key);
    if (!object) return Response.json({ error: "No encontramos el archivo original. Vuelve a subirlo." }, { status: 404 });
    const input = new Uint8Array(await object.arrayBuffer());
    const image = await assetForPost(input, format).catch(() => null);
    if (!image) return Response.json({ error: "No se pudo leer esta imagen. Prueba subiéndola otra vez en JPG." }, { status: 422 });
    const mediaId = crypto.randomUUID();
    await env.BUCKET.put(`media/${mediaId}`, new Uint8Array(image.bytes), {
      httpMetadata: { contentType: "image/jpeg", cacheControl: "private, max-age=300" },
      customMetadata: { ownerId },
    });
    return Response.json({ mediaUrl: `/api/media/${mediaId}`, adjustment: image.adjustment }, { status: 201 });
  } catch (error) {
    console.error("Unable to prepare a library photo", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo preparar la foto. Intenta de nuevo." }, { status: 503 });
  }
}
