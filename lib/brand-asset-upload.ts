// Carga directa a R2 desde el navegador: URL firmada, envío y registro del recurso.
export type UploadedAsset = { id: string; name: string; contentType: string; size: number; sourceUrl?: string; createdAt?: number };

export const ASSET_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf,text/plain,text/markdown,.pdf,.jpg,.jpeg,.png,.webp,.txt,.md";
const TYPE_BY_EXTENSION: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", md: "text/markdown", txt: "text/plain" };

export async function uploadBrandAsset(brandId: string, file: File, sourceUrl: string): Promise<UploadedAsset> {
  const contentType = file.type || (TYPE_BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "");
  if (!file.size || file.size > 15 * 1024 * 1024) throw new Error("Máximo 15 MB por archivo.");
  const signedResponse = await fetch(`/api/brands/${brandId}/assets/presign`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contentType, size: file.size }) });
  const signed = await signedResponse.json() as { error?: string; uploadUrl?: string; headers?: Record<string, string>; assetId?: string; objectKey?: string };
  if (!signedResponse.ok || !signed.uploadUrl || !signed.headers || !signed.assetId || !signed.objectKey) throw new Error(signed.error ?? "No se pudo preparar la carga del archivo.");
  const upload = await fetch(signed.uploadUrl, { method: "PUT", headers: signed.headers, body: file });
  if (!upload.ok) throw new Error("No se pudo cargar el recurso. Revisa la configuración CORS del bucket R2.");
  const response = await fetch(`/api/brands/${brandId}/assets/${signed.assetId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: file.name, contentType, size: file.size, objectKey: signed.objectKey, sourceUrl }) });
  const data = await response.json() as { error?: string; asset?: UploadedAsset };
  if (!response.ok || !data.asset) throw new Error(data.error ?? "No se pudo registrar el recurso.");
  return data.asset;
}
