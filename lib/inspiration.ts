// Banco de inspiración: imágenes de terceros (por ejemplo, descargadas de Pinterest)
// que solo marcan el concepto visual de una marca. Nunca se publican ni se editan:
// la IA crea una fotografía original con ese ambiente, paleta y tipo de composición.

const INSPIRATION_LABEL = /inspiraci[oó]n|inspo\b|concepto|moodboard|mood ?board|pinterest|referencias? de estilo/i;

/** Un archivo es de inspiración si su nombre o alguna carpeta que lo contiene lo indica. */
export function isInspirationSource(name: string, folders: readonly string[] = []) {
  const normalized = (value: string) => value.normalize("NFC");
  return INSPIRATION_LABEL.test(normalized(name)) || folders.some(folder => INSPIRATION_LABEL.test(normalized(folder)));
}

/** Máximo de imágenes de inspiración que ve el agente por pieza. */
export const MAX_INSPIRATION_IMAGES = 3;

export const INSPIRATION_NOTE = "REFERENCIAS DE CONCEPTO DE TERCEROS (banco de inspiración). No pertenecen a la marca y no se pueden publicar. Úsalas solo para entender el ambiente, la paleta, la luz, el estilo fotográfico y el tipo de composición que busca la marca. Crea una escena completamente original: no reproduzcas personas, rostros, productos, logos, textos, obras, lugares reconocibles ni la composición exacta de ninguna de ellas.";

export const ORIGINAL_SCENE_RULE = "No hay fotografía real de la marca para esta pieza. Genera una fotografía original nueva que siga el concepto descrito. No reproduzcas ninguna imagen existente, persona real, producto o logo de otra marca, ni lugares o inmuebles concretos. No presentes la escena como un producto, proyecto o local real de la marca.";
