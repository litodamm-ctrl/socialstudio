import { normalizeWebsiteUrls, storedWebsiteUrls } from "@/lib/website-sources";
import { createR2PresignedUrl, env } from "@/lib/runtime";
import { ensureDefaultBrands } from "@/lib/brands";
import { assetThumbnail } from "@/lib/library-media";
import { thumbObjectKey } from "@/lib/library-store";

/** Abre el archivo original o, con ?thumb=1, su miniatura. */
export async function GET(request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para ver el recurso." }, { status: 401 });
  if (!env.DB || !env.BUCKET) return Response.json({ error: "La biblioteca de marca no está disponible." }, { status: 503 });
  const { id, assetId } = await context.params;
  try {
    const asset = await env.DB.prepare("SELECT object_key, content_type FROM brand_assets WHERE id = ? AND owner_id = ? AND brand_id = ?")
      .bind(assetId, ownerId, id).first<{ object_key: string; content_type: string }>();
    if (!asset) return Response.json({ error: "El recurso ya no existe." }, { status: 404 });
    if (!new URL(request.url).searchParams.has("thumb")) return Response.redirect(await createR2PresignedUrl("GET", asset.object_key, {}, 600), 302);
    if (!asset.content_type.startsWith("image/")) return Response.json({ error: "Este recurso no tiene miniatura." }, { status: 415 });
    // Se genera una sola vez y queda guardada: el contenido de un recurso nunca cambia.
    const thumbKey = thumbObjectKey(ownerId, id, assetId);
    const saved = await env.BUCKET.get(thumbKey);
    let thumbnail = saved ? new Uint8Array(await saved.arrayBuffer()) : null;
    if (!thumbnail) {
      const original = await env.BUCKET.get(asset.object_key);
      if (!original) return Response.json({ error: "No encontramos el archivo original." }, { status: 404 });
      const input = new Uint8Array(await original.arrayBuffer());
      const created = await assetThumbnail(input).catch(() => null);
      if (!created) return Response.json({ error: "No se pudo leer esta imagen." }, { status: 422 });
      thumbnail = new Uint8Array(created);
      await env.BUCKET.put(thumbKey, thumbnail, { httpMetadata: { contentType: "image/webp" }, customMetadata: { ownerId, brandId: id } })
        .catch(error => console.error("Unable to store a library thumbnail", error instanceof Error ? error.message : "unknown error"));
    }
    return new Response(thumbnail, { headers: { "content-type": "image/webp", "cache-control": "private, max-age=31536000, immutable" } });
  } catch (error) {
    console.error("Unable to read brand resource", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo abrir el recurso." }, { status: 503 });
  }
}

/** Cambia el proyecto (web) al que pertenece el archivo. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para cambiar el recurso." }, { status: 401 });
  if (!env.DB) return Response.json({ error: "La biblioteca de marca no está disponible." }, { status: 503 });
  const { id, assetId } = await context.params;
  let sourceUrl: unknown;
  try { sourceUrl = (await request.json() as { sourceUrl?: unknown }).sourceUrl; }
  catch { return Response.json({ error: "Elige un proyecto de la marca." }, { status: 400 }); }
  try {
    const brand = await env.DB.prepare("SELECT website_url, website_urls FROM brand_registry WHERE id = ? AND owner_id = ?")
      .bind(id, ownerId).first<{ website_url: string; website_urls: string }>();
    if (!brand) return Response.json({ error: "La marca no existe." }, { status: 404 });
    if (typeof sourceUrl !== "string" || (sourceUrl && !storedWebsiteUrls(brand.website_urls, brand.website_url).includes(sourceUrl))) return Response.json({ error: "Elige un proyecto de la marca." }, { status: 400 });
    const result = await env.DB.prepare("UPDATE brand_assets SET source_url = ? WHERE id = ? AND owner_id = ? AND brand_id = ?")
      .bind(sourceUrl, assetId, ownerId, id).run();
    if (!result.meta?.changes) return Response.json({ error: "El recurso ya no existe." }, { status: 404 });
    return Response.json({ sourceUrl });
  } catch (error) {
    console.error("Unable to update brand resource", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo cambiar el proyecto." }, { status: 503 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para quitar el recurso." }, { status: 401 });
  if (!env.DB || !env.BUCKET) return Response.json({ error: "La biblioteca de marca no está disponible." }, { status: 503 });
  const { id, assetId } = await context.params;
  try {
    await ensureDefaultBrands(env.DB, ownerId);
    const asset = await env.DB.prepare("SELECT object_key FROM brand_assets WHERE id = ? AND owner_id = ? AND brand_id = ?")
      .bind(assetId, ownerId, id).first<{ object_key: string }>();
    if (!asset) return Response.json({ error: "El recurso ya no existe." }, { status: 404 });
    await env.BUCKET.delete(asset.object_key);
    await env.DB.prepare("DELETE FROM brand_assets WHERE id = ? AND owner_id = ? AND brand_id = ?")
      .bind(assetId, ownerId, id).run();
    await env.BUCKET.delete(thumbObjectKey(ownerId, id, assetId))
      .catch(error => console.error("Unable to delete a library thumbnail", error instanceof Error ? error.message : "unknown error"));
    return Response.json({ deleted: true });
  } catch (error) {
    console.error("Unable to delete brand resource", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo quitar el recurso." }, { status: 503 });
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string; assetId: string }> }) {
  const ownerId = request.headers.get("oai-authenticated-user-id");
  if (!ownerId) return Response.json({ error: "Inicia sesión para agregar el recurso." }, { status: 401 });
  if (!env.DB || !env.BUCKET) return Response.json({ error: "La biblioteca de marca no está disponible." }, { status: 503 });
  const { id: brandId, assetId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return Response.json({ error: "El recurso no es válido." }, { status: 400 });
  try {
    await ensureDefaultBrands(env.DB, ownerId);
    const brand = await env.DB.prepare("SELECT id FROM brand_registry WHERE id = ? AND owner_id = ? AND active = 1").bind(brandId, ownerId).first<{ id: string }>();
    if (!brand) return Response.json({ error: "La marca no existe o está archivada." }, { status: 404 });
    const input = await request.json() as { name?: unknown; contentType?: unknown; size?: unknown; objectKey?: unknown; sourceUrl?: unknown };
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 180) : "";
    const contentType = typeof input.contentType === "string" ? input.contentType : "";
    const size = Number(input.size);
    const sourceUrl = typeof input.sourceUrl === "string" && input.sourceUrl.trim() ? normalizeWebsiteUrls([input.sourceUrl])[0] : "";
    const objectKey = `brand-assets/${ownerId}/${brandId}/${assetId}`;
    if (!name || input.objectKey !== objectKey || !Number.isSafeInteger(size) || size < 1 || size > 15 * 1024 * 1024) return Response.json({ error: "Los datos del recurso no son válidos." }, { status: 400 });
    const object = await env.BUCKET.head(objectKey);
    if (!object || object.customMetadata?.ownerId !== ownerId || object.customMetadata?.brandId !== brandId || object.httpMetadata?.contentType !== contentType || object.size !== size) return Response.json({ error: "La carga del archivo no terminó correctamente." }, { status: 409 });
    const duplicate = await env.DB.prepare("SELECT id FROM brand_assets WHERE id = ? AND owner_id = ? AND brand_id = ?").bind(assetId, ownerId, brandId).first<{ id: string }>();
    if (duplicate) return Response.json({ error: "El recurso ya fue agregado." }, { status: 409 });
    await env.DB.prepare("INSERT INTO brand_assets (id, owner_id, brand_id, name, content_type, object_key, file_size, created_at, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(assetId, ownerId, brandId, name, contentType, objectKey, size, Date.now(), sourceUrl).run();
    return Response.json({ asset: { id: assetId, name, contentType, size, sourceUrl, createdAt: Date.now() } }, { status: 201 });
  } catch (error) {
    console.error("Unable to finalize direct brand asset upload", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "No se pudo registrar el recurso." }, { status: 503 });
  }
}

