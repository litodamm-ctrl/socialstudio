import { referenceKey } from "./reference-usage";
import type { LibraryAsset } from "./library";

export function thumbObjectKey(ownerId: string, brandId: string, assetId: string) { return `brand-thumbs/${ownerId}/${brandId}/${assetId}.webp`; }

type UsageRow = { brand: string; source_key: string; uses: number; last_used: number };

// El historial guarda una huella de cada archivo por formato: feed e historias se cuentan por separado.
async function loadUsage(db: D1Database, ownerId: string) {
  try {
    const rows = await db.prepare("SELECT brand, source_key, uses, last_used FROM brand_reference_usage WHERE owner_id = ?").bind(ownerId).all<UsageRow>();
    return new Map((rows.results ?? []).map(row => [`${row.brand}\n${row.source_key}`, row]));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // La tabla se crea con la primera generación: sin ella, nada se ha usado todavía.
    if (/no such table/i.test(message)) return new Map<string, UsageRow>();
    console.error("Unable to read library usage", message);
    return null;
  }
}

/** Todos los recursos de las marcas activas, con el uso que les ha dado el agente. */
export async function listLibrary(db: D1Database, ownerId: string): Promise<LibraryAsset[]> {
  const [assets, usage] = await Promise.all([
    db.prepare(`SELECT a.id, a.brand_id AS brandId, b.name AS brand, a.name, a.content_type AS contentType, a.file_size AS size,
      a.source_url AS sourceUrl, a.created_at AS createdAt, a.object_key AS objectKey
      FROM brand_assets a JOIN brand_registry b ON b.id = a.brand_id AND b.owner_id = a.owner_id
      WHERE a.owner_id = ? AND b.active = 1 ORDER BY a.created_at DESC`).bind(ownerId).all<Omit<LibraryAsset, "uses" | "lastUsed"> & { objectKey: string }>(),
    loadUsage(db, ownerId),
  ]);
  return (assets.results ?? []).map(({ objectKey, ...asset }) => {
    const rows = usage ? ["feed", "story"].flatMap(format => usage.get(`${asset.brand}\n${referenceKey(`${format}:asset:${objectKey}`)}`) ?? []) : [];
    return {
      ...asset,
      uses: usage ? rows.reduce((total, row) => total + row.uses, 0) : null,
      lastUsed: rows.length ? Math.max(...rows.map(row => row.last_used)) : null,
    };
  });
}
