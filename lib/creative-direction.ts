// Dirección de arte determinista por fecha y formato.
// Cada pieza recibe una combinación distinta de ángulo de contenido, encuadre,
// luz y plantilla de texto, de modo que 30 días de piloto automático no se vean
// como la misma publicación repetida. Solo describe cámara, luz y composición:
// nunca autoriza a cambiar el producto ni a añadir elementos.

export type MediaFormat = "Imagen" | "Historia";
export type OverlayLayout = "inferior" | "superior" | "franja" | "limpio";
export type CreativeDirection = {
  angle: string;
  shot: string;
  light: string;
  layout: OverlayLayout;
  /** Instrucción para que la foto deje libre la zona donde irá el texto real. */
  layoutPrompt: string;
};

const DAY = 86_400_000;

const ANGLES: Record<string, string[]> = {
  Ventas: [
    "un detalle concreto y visible del producto que lo hace deseable",
    "una ocasión de uso específica en la que este producto encaja",
    "para quién es ideal, como regalo o como gusto propio",
    "la duda más frecuente antes de consultar, resuelta con datos confirmados",
  ],
  Comunidad: [
    "una pregunta abierta que invite a responder en comentarios",
    "un momento cotidiano en el que el público se reconozca",
    "el vínculo de la marca con su ciudad o su lugar",
    "los valores de la marca, sin inventar historias ni personas",
  ],
  Educación: [
    "un consejo práctico y confirmado relacionado con el producto",
    "cómo elegir, combinar o cuidar lo que ofrece la marca",
    "un error o mito común y la forma correcta de verlo",
    "una explicación breve, en dos o tres ideas, de algo útil",
  ],
  Reconocimiento: [
    "lo que hace distinta a esta marca frente a lo genérico",
    "la estética y el estilo propios de la marca",
    "una pieza o servicio insignia de la marca",
    "la promesa de la marca dicha en una sola frase",
  ],
};

const SHOTS = [
  "plano medio con el sujeto ligeramente descentrado según la regla de tercios",
  "primer plano cerrado que resalta la textura y los materiales reales",
  "plano abierto con mucho aire y un fondo limpio y continuo",
  "vista frontal simétrica y sobria, de catálogo editorial",
  "ángulo de tres cuartos con poca profundidad de campo y fondo suavemente desenfocado",
  "composición en diagonal, dinámica, con el sujeto completo dentro del encuadre",
];

const LIGHTS = [
  "luz natural lateral y suave, como de ventana",
  "luz cálida de atardecer, con tonos dorados contenidos",
  "luz difusa de estudio, con sombras suaves y limpias",
  "luz fresca de mañana, luminosa y con blancos limpios",
  "contraste medio, sombras definidas y un fondo más oscuro y elegante",
];

const FEED_LAYOUTS: OverlayLayout[] = ["inferior", "limpio", "franja", "superior"];
const STORY_LAYOUTS: OverlayLayout[] = ["inferior", "superior"];

const LAYOUT_PROMPTS: Record<MediaFormat, Record<OverlayLayout, string>> = {
  Imagen: {
    inferior: "Deja el tercio inferior de la imagen como fondo tranquilo y sin detalles importantes: allí se superpondrá el texto. Ubica el sujeto en los dos tercios superiores.",
    superior: "Deja el tercio superior de la imagen como fondo tranquilo y sin detalles importantes: allí se superpondrá el texto. Ubica el sujeto en los dos tercios inferiores.",
    franja: "El 24% inferior de la imagen quedará cubierto por una franja de color. Ubica el sujeto completo en el 72% superior y no pongas nada importante abajo.",
    limpio: "La fotografía va sola, sin titular. Compón el sujeto con equilibrio y deja la esquina inferior izquierda sin detalles importantes.",
  },
  Historia: {
    inferior: "Ubica el sujeto en la mitad superior del lienzo, entre el 15% y el 55% de la altura. Deja la mitad inferior como fondo tranquilo y continuo: allí se superpondrá el texto.",
    superior: "Ubica el sujeto en la mitad inferior del lienzo, entre el 48% y el 82% de la altura. Deja la mitad superior como fondo tranquilo y continuo: allí se superpondrá el texto.",
    franja: "",
    limpio: "",
  },
};

function pick<T>(items: T[], index: number): T {
  return items[((index % items.length) + items.length) % items.length];
}

/** `date` es la fecha local de publicación en formato AAAA-MM-DD. */
export function creativeDirection(date: string, mediaType: MediaFormat, objective: string): CreativeDirection {
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY);
  // La historia y el feed del mismo día no deben compartir encuadre ni luz.
  const shift = mediaType === "Historia" ? 3 : 0;
  const layout = mediaType === "Historia" ? pick(STORY_LAYOUTS, day) : pick(FEED_LAYOUTS, day);
  const angles = ANGLES[objective] ?? ANGLES.Reconocimiento;
  return {
    // El objetivo rota cada cuatro días; dividir evita repetir el mismo ángulo en cada vuelta.
    angle: pick(angles, Math.floor(day / 4) + shift),
    shot: pick(SHOTS, day + shift),
    light: pick(LIGHTS, day * 2 + shift),
    layout,
    layoutPrompt: LAYOUT_PROMPTS[mediaType][layout],
  };
}
