import { isDneyla } from "./brand-presets";
import { isManglar } from "./manglar-preset";

// Reglas de la Biblioteca que comparten el servidor y la pantalla.
export type AssetKind = "photo" | "logo" | "document";
export type LibraryAsset = {
  id: string;
  brandId: string;
  brand: string;
  name: string;
  contentType: string;
  size: number;
  sourceUrl: string;
  createdAt: number;
  /** Veces que el agente la eligió como foto principal; null si no se pudo consultar. */
  uses: number | null;
  lastUsed: number | null;
};

// Mismo criterio que usa generate-creative para reconocer el logo entre los recursos.
export function isLogoName(name: string) { return /logo|identidad|brand.?mark/i.test(name); }

export function assetKind(asset: { name: string; contentType: string }): AssetKind {
  if (!asset.contentType.startsWith("image/")) return "document";
  return isLogoName(asset.name) ? "logo" : "photo";
}

/** D'Neyla y Manglar combinan todas sus fuentes; las demás marcas trabajan un proyecto (web) por pieza. */
export function needsProject(brand: { name: string; websiteUrls: string[] }) {
  return brand.websiteUrls.length > 0 && !isDneyla(brand.name) && !isManglar(brand.name);
}

/**
 * Con webs registradas, generate-creative solo toma los recursos del proyecto elegido y los logos.
 * Un archivo sin proyecto, o de una web que ya no está en la marca, nunca llega al agente.
 */
export function ignoredByAgent(asset: { name: string; sourceUrl: string }, brand: { name: string; websiteUrls: string[] }) {
  return needsProject(brand) && !isLogoName(asset.name) && !brand.websiteUrls.includes(asset.sourceUrl);
}

export function matchesSearch(name: string, query: string) {
  const plain = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return plain(query).split(/\s+/).filter(Boolean).every(word => plain(name).includes(word));
}

/** Proyecto en corto para los menús: dominio y ruta, sin https ni www. */
export function projectLabel(url: string) {
  return url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
}
