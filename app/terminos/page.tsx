import Link from "next/link";
import type { Metadata } from "next";
import { LegalPage, legalContact } from "@/components/legal-page";

export const metadata: Metadata = { title: "Términos del servicio · Social Studio" };

export default function TermsPage() {
  const mail = <a href={`mailto:${legalContact}`}>{legalContact}</a>;
  return <LegalPage title="Términos del servicio" englishTitle="Terms of Service" english={<>
    <p>These terms govern the use of Social Studio, a tool operated by David Marrugo in Cartagena de Indias, Colombia, to plan, create and publish content for brands&apos; own social media accounts. By using it you accept these terms.</p>
    <h3>Use of the service</h3>
    <ul>
      <li>Access is limited to the owner and authorized collaborators of the brands managed in Social Studio.</li>
      <li>You may only connect accounts you own or are authorized to manage, through the official login of each platform.</li>
      <li>Nothing is published without your review: you approve each post, its caption, privacy and interaction settings, and the account it goes to.</li>
      <li>You must comply with the terms, community guidelines and branded content policies of TikTok, Instagram, Facebook and YouTube, including disclosing commercial content when it applies.</li>
      <li>By publishing to YouTube through Social Studio you agree to be bound by the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>.</li>
    </ul>
    <h3>Your content</h3>
    <p>You keep all rights to your content. You confirm you have the rights to the photos, text and other material you upload or publish, and you grant Social Studio only the permission needed to store, process and publish it on your behalf. Images created with AI are labelled as AI-generated when published to TikTok.</p>
    <h3>Third-party platforms</h3>
    <p>Publishing depends on TikTok, Meta, Google and other providers. Their approval processes, limits, outages or changes may affect the service, and we do not control them.</p>
    <h3>Disconnection and termination</h3>
    <p>You may disconnect any account or stop using the service at any time. We may suspend access that breaks these terms or platform rules.</p>
    <h3>Liability</h3>
    <p>The service is provided as is. To the extent permitted by law, we are not liable for indirect damages or for decisions made by third-party platforms about your content or accounts.</p>
    <h3>Law and contact</h3>
    <p>These terms are governed by the laws of Colombia. Questions: {mail}. See also our <Link href="/privacidad">Privacy Policy</Link>.</p>
  </>}>
    <p>Estos términos regulan el uso de Social Studio, una herramienta operada por David Marrugo en Cartagena de Indias, Colombia, para planear, crear y publicar contenido en las cuentas de redes sociales propias de las marcas. Al usarla aceptas estos términos.</p>
    <h2>Uso del servicio</h2>
    <ul>
      <li>El acceso está limitado al propietario y a los colaboradores autorizados de las marcas gestionadas en Social Studio.</li>
      <li>Solo puedes conectar cuentas propias o que estés autorizado a gestionar, mediante el inicio de sesión oficial de cada plataforma.</li>
      <li>Nada se publica sin tu revisión: apruebas cada publicación, su texto, la privacidad, las interacciones y la cuenta de destino.</li>
      <li>Debes cumplir los términos, las normas de la comunidad y las políticas de contenido de marca de TikTok, Instagram, Facebook y YouTube, incluida la declaración de contenido comercial cuando corresponda.</li>
      <li>Al publicar en YouTube desde Social Studio aceptas quedar obligado por los <a href="https://www.youtube.com/t/terms">Términos del Servicio de YouTube</a>.</li>
    </ul>
    <h2>Tu contenido</h2>
    <p>Conservas todos los derechos sobre tu contenido. Confirmas que tienes los derechos de las fotos, textos y demás material que subes o publicas, y concedes a Social Studio solo el permiso necesario para guardarlo, procesarlo y publicarlo en tu nombre. Las imágenes creadas con IA se marcan como generadas por IA al publicarse en TikTok.</p>
    <h2>Plataformas de terceros</h2>
    <p>La publicación depende de TikTok, Meta, Google y otros proveedores. Sus procesos de aprobación, límites, fallas o cambios pueden afectar el servicio y no los controlamos.</p>
    <h2>Desconexión y terminación</h2>
    <p>Puedes desconectar cualquier cuenta o dejar de usar el servicio en cualquier momento. Podemos suspender el acceso que incumpla estos términos o las reglas de las plataformas.</p>
    <h2>Responsabilidad</h2>
    <p>El servicio se ofrece tal como está. En la medida que lo permita la ley, no respondemos por daños indirectos ni por decisiones de plataformas de terceros sobre tu contenido o tus cuentas.</p>
    <h2>Ley aplicable y contacto</h2>
    <p>Estos términos se rigen por las leyes de Colombia. Consultas: {mail}. Consulta también la <Link href="/privacidad">Política de privacidad</Link>.</p>
  </LegalPage>;
}
