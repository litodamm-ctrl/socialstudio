import sharp from "sharp";
import { formatStory } from "./story-format";

// Los recursos pesan hasta 15 MB y pueden venir de cámaras de más de 100 megapíxeles.
const READ = { limitInputPixels: 120_000_000 };
// Instagram rechaza en el feed lo que esté fuera de 4:5 a 1.91:1.
const TALLEST = 4 / 5;
const WIDEST = 1.91;
const MAX_CROP = 0.1;

export function assetThumbnail(input: Uint8Array) {
  return sharp(input, READ).rotate().resize(480, 480, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 74 }).toBuffer();
}

export type PostImage = { bytes: Buffer; adjustment: "none" | "cropped" | "framed" };

/**
 * Convierte un recurso (JPG, PNG o WebP) en el JPG que aceptan las publicaciones.
 * Si la proporción no cabe en Instagram, recorta un borde mínimo o, si se perdería
 * más del 10 %, conserva la foto completa sobre un fondo desenfocado.
 */
export async function assetForPost(input: Uint8Array, format: "Imagen" | "Historia"): Promise<PostImage> {
  const { data, info } = await sharp(input, READ).rotate()
    .resize(2160, 2160, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
  const ratio = info.width / info.height;
  if (format === "Historia") {
    return { bytes: await formatStory(data), adjustment: Math.abs(ratio - 9 / 16) < 0.01 ? "none" : "framed" };
  }
  if (ratio >= TALLEST && ratio <= WIDEST) {
    const bytes = await sharp(data).resize(1440, 1800, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
    return { bytes, adjustment: "none" };
  }
  const tall = ratio < TALLEST;
  const lost = tall ? 1 - ratio / TALLEST : 1 - WIDEST / ratio;
  if (lost <= MAX_CROP) {
    // El redondeo se hace hacia adentro para no salir del rango por un píxel.
    const width = tall ? Math.min(1440, info.width) : Math.min(1440, Math.floor(info.height * WIDEST));
    const height = tall ? Math.floor(width / TALLEST) : Math.ceil(width / WIDEST);
    const bytes = await sharp(data).resize(width, height, { fit: "cover", position: "centre" }).jpeg({ quality: 90 }).toBuffer();
    return { bytes, adjustment: "cropped" };
  }
  const width = 1080;
  const height = tall ? 1350 : 566;
  const foreground = await sharp(data).resize(width, height, { fit: "inside" }).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
  const backdrop = await sharp(data).resize(width, height, { fit: "cover" }).blur(45).toBuffer();
  const bytes = await sharp(backdrop).composite([{
    input: foreground.data,
    left: Math.floor((width - foreground.info.width) / 2),
    top: Math.floor((height - foreground.info.height) / 2),
  }]).jpeg({ quality: 90 }).toBuffer();
  return { bytes, adjustment: "framed" };
}
