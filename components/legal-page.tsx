import Link from "next/link";
import type { ReactNode } from "react";

export const legalContact = "litodamm@gmail.com";
export const legalUpdated = "16 de diciembre de 2026";

export function LegalPage({ title, englishTitle, children, english }: { title: string; englishTitle: string; children: ReactNode; english: ReactNode }) {
  return <main style={{ minHeight: "100svh", background: "#f5f7f5", padding: "48px 20px", color: "#17392f" }}>
    <article style={{ maxWidth: 760, margin: "0 auto", background: "white", borderRadius: 24, padding: "40px clamp(20px, 5vw, 48px)", boxShadow: "0 20px 60px #16231b14", lineHeight: 1.65, fontSize: 16 }}>
      <p style={{ margin: "0 0 6px", color: "#668275", fontSize: 13, fontWeight: 700, letterSpacing: 1 }}>SOCIAL STUDIO</p>
      <h1 style={{ margin: "0 0 4px", fontSize: 32, lineHeight: 1.2 }}>{title}</h1>
      <p style={{ margin: "0 0 28px", color: "#66736c" }}>Última actualización: {legalUpdated} · <a href="#english">English version</a></p>
      {children}
      <hr style={{ margin: "40px 0", border: 0, borderTop: "1px solid #dfe7e2" }} />
      <section id="english" lang="en">
        <h2 style={{ fontSize: 26 }}>{englishTitle}</h2>
        <p style={{ color: "#66736c" }}>Last updated: December 16, 2026</p>
        {english}
      </section>
      <p style={{ marginTop: 40, fontSize: 14, color: "#66736c" }}><Link href="/privacidad">Política de privacidad / Privacy Policy</Link> · <Link href="/terminos">Términos / Terms of Service</Link></p>
    </article>
  </main>;
}
