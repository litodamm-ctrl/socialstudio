import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Social Studio · Calendario de Instagram",
  description: "Organiza y programa contenido de Instagram para tus marcas.",
  other: {
    "codex-preview": "development",
  },
  applicationName: "Social Studio",
  appleWebApp: { capable: true, title: "Social Studio", statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/favicon.svg", type: "image/svg+xml" }, { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    shortcut: "/favicon.svg",
    // El iPhone guarda el ícono una sola vez al agregar la app; ?v= obliga a pedir esta versión.
    apple: [{ url: "/apple-touch-icon.png?v=2", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#165b4a",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="antialiased">{children}</body>
    </html>
  );
}
