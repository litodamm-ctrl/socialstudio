import sharp, { type OverlayOptions } from "sharp";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fontData from "./overlay-fonts.json" with { type: "json" };
import type { MediaFormat, OverlayLayout } from "./creative-direction";

// La IA entrega solo la fotografía. El titular, el mensaje, la llamada a la
// acción y la marca se componen aquí con tipografía real y posiciones fijas:
// así el texto siempre es legible, sin letras deformadas ni logos inventados.

export type Typeface = "sans" | "serif";
export type OverlayInput = {
  image: Uint8Array;
  mediaType: MediaFormat;
  layout: OverlayLayout;
  brand: string;
  brandColor?: string;
  typeface?: Typeface;
  headline?: string;
  message?: string;
  cta?: string;
  /** Logo real de la marca. Solo se usa si tiene fondo transparente. */
  logo?: Uint8Array | null;
};

type FontKey = keyof typeof fontData;
const FONT_FAMILY: Record<FontKey, string> = {
  sansBold: "Montserrat Bold",
  sansMedium: "Montserrat Medium",
  serifBold: "Playfair Display SemiBold",
};

let fontDirectory: string | null = null;
function fontFile(key: FontKey) {
  if (!fontDirectory) {
    fontDirectory = join(tmpdir(), "social-studio-fonts-v1");
    mkdirSync(fontDirectory, { recursive: true });
  }
  const path = join(fontDirectory, `${key}.ttf`);
  if (!existsSync(path)) writeFileSync(path, Buffer.from(fontData[key], "base64"));
  return path;
}

/** Deja solo caracteres que las fuentes incluidas pueden dibujar (sin emojis). */
export function cleanOverlayText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return "";
  const text = value.normalize("NFC")
    .replace(/[^ -~ -ſ–—‘’“”…]/g, " ")
    .replace(/#\S+/g, " ").replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(maxLength * 0.6))).replace(/[\s,;:.\-–—¿¡]+$/, "");
}

function hexToRgb(value: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(value?.trim() ?? "");
  if (!match) return fallback;
  const number = parseInt(match[1], 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}
const luminance = ([r, g, b]: [number, number, number]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const toHex = (rgb: [number, number, number]) => `#${rgb.map(part => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const escapeMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type TextStyle = { font: FontKey; size: number; minSize: number; color: string; width: number; maxHeight: number; letterSpacing?: number; lineSpacing?: number };
type Layer = { input: Buffer; width: number; height: number };

async function renderText(text: string, style: TextStyle): Promise<Layer | null> {
  if (!text) return null;
  let size = style.size;
  for (;;) {
    const spacing = style.letterSpacing ? ` letter_spacing="${Math.round(style.letterSpacing * 1024)}"` : "";
    const markup = `<span foreground="${style.color}" size="${Math.round(size * 1024)}"${spacing}>${escapeMarkup(text)}</span>`;
    const { data, info } = await sharp({
      text: { text: markup, font: FONT_FAMILY[style.font], fontfile: fontFile(style.font), rgba: true, width: style.width, dpi: 72, wrap: "word", spacing: Math.round(size * (style.lineSpacing ?? 0.16)) },
    }).png().toBuffer({ resolveWithObject: true });
    if ((info.height <= style.maxHeight && info.width <= style.width) || size <= style.minSize) {
      if (info.height <= style.maxHeight && info.width <= style.width) return { input: data, width: info.width, height: info.height };
      // Último recurso: reducir para que nunca se salga de su zona.
      const fitted = await sharp(data).resize(style.width, style.maxHeight, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      return { input: fitted.data, width: fitted.info.width, height: fitted.info.height };
    }
    size = Math.max(style.minSize, Math.floor(size * 0.92));
  }
}

/** Devuelve el logo listo para superponer, o null si conviene escribir el nombre. */
async function prepareLogo(bytes: Uint8Array | null | undefined, backgroundLuminance: number, textColor: [number, number, number], maxWidth: number, maxHeight: number): Promise<Layer | null> {
  if (!bytes?.byteLength) return null;
  try {
    const meta = await sharp(bytes, { limitInputPixels: 25_000_000 }).metadata();
    if (!meta.hasAlpha) return null;
    const trimmed = await sharp(bytes, { limitInputPixels: 25_000_000 }).rotate().trim().toBuffer().catch(() => Buffer.from(bytes));
    const sample = await sharp(trimmed).resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let opaque = 0, light = 0;
    const pixels = sample.info.width * sample.info.height;
    for (let offset = 0; offset < sample.data.length; offset += 4) {
      const alpha = sample.data[offset + 3] / 255;
      opaque += alpha;
      light += alpha * luminance([sample.data[offset], sample.data[offset + 1], sample.data[offset + 2]]);
    }
    const coverage = opaque / pixels;
    // Un "logo" sin transparencia real es una foto o una placa: no se pega sobre la imagen.
    if (coverage > 0.92 || coverage < 0.02) return null;
    const resized = sharp(trimmed).resize(maxWidth, maxHeight, { fit: "inside", withoutEnlargement: false });
    const contrast = Math.abs(light / opaque - backgroundLuminance);
    if (contrast >= 0.35) {
      const { data, info } = await resized.png().toBuffer({ resolveWithObject: true });
      return { input: data, width: info.width, height: info.height };
    }
    // Poco contraste: versión monocromática solo para logos de trazo, no para placas rellenas.
    if (coverage > 0.55) return null;
    const alpha = await resized.ensureAlpha().extractChannel("alpha").toBuffer({ resolveWithObject: true });
    const { data, info } = await sharp({ create: { width: alpha.info.width, height: alpha.info.height, channels: 3, background: { r: textColor[0], g: textColor[1], b: textColor[2] } } })
      .joinChannel(alpha.data).png().toBuffer({ resolveWithObject: true });
    return { input: data, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

function gradient(width: number, height: number, color: string, direction: "down" | "up", from: number, to: number, opacity: number) {
  // direction "up": transparente arriba y denso abajo. "down": denso arriba.
  const stops = direction === "up"
    ? `<stop offset="${from}" stop-color="${color}" stop-opacity="0"/><stop offset="${to}" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${color}" stop-opacity="${opacity}"/>`
    : `<stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="${from}" stop-color="${color}" stop-opacity="${opacity}"/><stop offset="${to}" stop-color="${color}" stop-opacity="0"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient></defs><rect width="${width}" height="${height}" fill="url(#g)"/></svg>`);
}
const rect = (width: number, height: number, color: string, opacity = 1) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}" fill-opacity="${opacity}"/></svg>`);

export async function composeCreative(input: OverlayInput): Promise<Buffer> {
  const story = input.mediaType === "Historia";
  const width = 1080;
  const height = story ? 1920 : 1080;
  const layout: OverlayLayout = story && (input.layout === "franja" || input.layout === "limpio") ? "inferior" : input.layout;
  const margin = story ? 96 : 76;
  const textWidth = width - margin * 2;
  const brandRgb = hexToRgb(input.brandColor, [40, 40, 40]);
  // Velo oscuro teñido con el color de marca: integra el texto sin tapar la foto.
  const scrim = toHex(brandRgb.map(part => part * 0.16) as [number, number, number]);
  const bandLight = luminance(brandRgb) > 0.6;
  const onBand: [number, number, number] = bandLight ? [28, 28, 28] : [255, 255, 255];
  const band = layout === "franja";
  const textRgb: [number, number, number] = band ? onBand : [255, 255, 255];
  const textColor = toHex(textRgb);
  const headlineFont: FontKey = input.typeface === "serif" ? "serifBold" : "sansBold";

  const headline = layout === "limpio" ? "" : cleanOverlayText(input.headline, story ? 60 : 56);
  const message = story ? cleanOverlayText(input.message, 120) : "";
  const cta = story ? cleanOverlayText(input.cta, 44) : "";
  const brandName = cleanOverlayText(input.brand, 36).toUpperCase();

  const base = await sharp(input.image, { limitInputPixels: 40_000_000 }).rotate()
    .resize(width, height, { fit: "cover", position: "centre" }).flatten({ background: "#ffffff" }).png().toBuffer();

  const bandHeight = 260;
  const headlineLayer = await renderText(headline, {
    font: headlineFont, color: textColor, width: textWidth,
    size: story ? 86 : band ? 48 : 64, minSize: story ? 52 : band ? 34 : 40,
    maxHeight: story ? 330 : band ? 124 : 236, lineSpacing: input.typeface === "serif" ? 0.1 : 0.14,
  });
  const messageLayer = await renderText(message, { font: "sansMedium", color: textColor, width: textWidth, size: 42, minSize: 32, maxHeight: 190, lineSpacing: 0.3 });
  const ctaLayer = await renderText(cta, { font: "sansBold", color: textColor, width: textWidth, size: 36, minSize: 28, maxHeight: 96, letterSpacing: 0.5 });
  const markLayer = await prepareLogo(input.logo, band ? luminance(brandRgb) : 0.1, textRgb, story ? 300 : 240, story ? 78 : 58)
    ?? await renderText(brandName, { font: "sansBold", color: textColor, width: textWidth, size: story ? 26 : 21, minSize: 16, maxHeight: story ? 40 : 34, letterSpacing: story ? 5 : 4 });

  // Pila vertical de elementos, de arriba hacia abajo.
  const rule: Layer | null = cta ? { input: await sharp(rect(88, 4, textColor)).png().toBuffer(), width: 88, height: 4 } : null;
  const stack: Array<{ layer: Layer; gapBefore: number }> = [];
  const push = (layer: Layer | null, gap: number) => { if (layer) stack.push({ layer, gapBefore: stack.length ? gap : 0 }); };
  if (layout === "superior" || story) {
    push(markLayer, 0);
    push(headlineLayer, story ? 34 : 24);
  } else {
    push(headlineLayer, 0);
    push(markLayer, band ? 18 : 24);
  }
  push(messageLayer, 38);
  push(rule, 40);
  push(ctaLayer, 22);
  const stackHeight = stack.reduce((total, item) => total + item.gapBefore + item.layer.height, 0);

  const layers: OverlayOptions[] = [];
  let top: number;
  if (!stack.length) {
    top = 0; // Sin texto ni marca: la fotografía queda intacta.
  } else if (layout === "superior") {
    top = story ? 300 : margin;
    const reach = Math.min(0.9, (top + stackHeight + (story ? 260 : 200)) / height);
    layers.push({ input: gradient(width, height, scrim, "down", Math.max(0, reach - 0.3), reach, story ? 0.76 : 0.7), left: 0, top: 0 });
  } else if (band) {
    layers.push({ input: rect(width, bandHeight, toHex(brandRgb)), left: 0, top: height - bandHeight });
    top = height - bandHeight + Math.max(24, Math.round((bandHeight - stackHeight) / 2));
  } else {
    // "inferior" y "limpio": texto anclado abajo. En historias se respeta la interfaz de Instagram.
    const bottom = story ? 1500 : height - margin;
    top = bottom - stackHeight;
    const start = Math.max(0.05, (top - (story ? 240 : 200)) / height);
    const dense = Math.min(0.98, (top + Math.min(stackHeight * 0.45, 180)) / height);
    layers.push({ input: gradient(width, height, scrim, "up", start, dense, layout === "limpio" ? 0.5 : story ? 0.74 : 0.7), left: 0, top: 0 });
  }
  for (const item of stack) {
    top += item.gapBefore;
    layers.push({ input: item.layer.input, left: margin, top: Math.round(top) });
    top += item.layer.height;
  }
  return sharp(base).composite(layers).jpeg({ quality: 91, chromaSubsampling: "4:4:4", mozjpeg: true }).toBuffer();
}
