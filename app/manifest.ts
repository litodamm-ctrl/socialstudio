import type { MetadataRoute } from "next";

// Permite instalar Social Studio como app en el PC (Chrome o Edge) y en el móvil.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Social Studio",
    short_name: "Social Studio",
    description: "Crea, programa y supervisa el contenido de Instagram de tus marcas.",
    lang: "es-CO",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f6f8f6",
    theme_color: "#165b4a",
    categories: ["business", "productivity", "social"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Jefe de agentes", short_name: "Jefe", description: "Pregunta cómo va la producción", url: "/?section=supervisor", icons: [{ src: "/icons/shortcut-supervisor.png", sizes: "96x96", type: "image/png" }] },
      { name: "SEO y Google", short_name: "SEO", url: "/?section=seo", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
