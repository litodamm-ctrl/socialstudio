import type { Metadata } from "next";
import { LegalPage, legalContact } from "@/components/legal-page";

export const metadata: Metadata = { title: "Política de privacidad · Social Studio" };

export default function PrivacyPage() {
  const mail = <a href={`mailto:${legalContact}`}>{legalContact}</a>;
  return <LegalPage title="Política de privacidad" englishTitle="Privacy Policy" english={<>
    <p>Social Studio is a content planning and publishing tool operated by David Marrugo in Cartagena de Indias, Colombia. It helps the owner and authorized collaborators of a group of brands plan, create and schedule posts for those brands&apos; own social media accounts. This policy explains what data we handle and why.</p>
    <h3>Data we collect</h3>
    <ul>
      <li><strong>Social account data you authorize.</strong> When you connect Instagram, Facebook, TikTok or YouTube through the platform&apos;s official login, we receive the permissions you approve: account ID, username or display name, profile picture, and access and refresh tokens. From TikTok we request <code>user.info.basic</code> and <code>video.publish</code>; before each post we also read the creator settings TikTok provides (for example available privacy options and the maximum allowed interactions). From YouTube we request <code>youtube.upload</code> and <code>youtube.readonly</code>, only to upload the videos you approve, show the name of the connected channel and check each video&apos;s processing status.</li>
      <li><strong>Brand content.</strong> Brand descriptions, websites, photos you upload or link, captions, generated images, schedules and publishing results.</li>
      <li><strong>Technical data.</strong> Session cookies needed to keep you signed in, and server logs for security and troubleshooting.</li>
    </ul>
    <p>We never ask for or store your social media passwords.</p>
    <h3>How we use it</h3>
    <ul>
      <li>To publish only the content you review and approve, to the account you connected, at the time you choose, and to show you its publishing status.</li>
      <li>To generate and edit images and captions for your brands. Brand descriptions and reference photos may be sent to our AI image and text provider (OpenAI) for that purpose only.</li>
      <li>To keep the service secure and working.</li>
    </ul>
    <p>We do not sell personal data, use it for advertising, or share TikTok, Instagram, Facebook or YouTube data with third parties other than the service providers that host and run Social Studio.</p>
    <h3>YouTube API Services</h3>
    <p>Social Studio uses YouTube API Services to publish videos on the channel you connect. By using that feature you agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>, and Google handles your data under the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. We store the channel ID and name, the encrypted tokens, and the title, description, schedule and status of each video you publish. Disconnecting the channel in Social Studio revokes our access and deletes its tokens right away. You can also revoke access from <a href="https://security.google.com/settings/security/permissions">your Google security settings</a>.</p>
    <h3>Service providers</h3>
    <p>Netlify (hosting and serverless functions), Cloudflare (database and file storage), OpenAI (content generation), and Meta, TikTok and Google/YouTube (the platforms you connect).</p>
    <h3>Storage and security</h3>
    <p>Access and refresh tokens are encrypted (AES) before being stored. Connections use HTTPS. A photo approved for TikTok is made available to TikTok only through a random, temporary link that stops working once the post finishes, is cancelled or expires.</p>
    <h3>Retention and deletion</h3>
    <p>We keep account data while the account is connected. You can disconnect a TikTok, Instagram, Facebook or YouTube account at any time in Social Studio, which deactivates its tokens, and you can also revoke access from the platform&apos;s own settings (in TikTok: Settings and privacy → Security and permissions → Apps and services). To have your data deleted, email {mail}; we will delete it within 30 days, except what we must keep by law.</p>
    <h3>Your rights</h3>
    <p>You may request access, correction or deletion of your personal data, or withdraw your consent, by writing to {mail}. Colombian data protection law (Ley 1581 de 2012) applies.</p>
    <h3>Children</h3>
    <p>Social Studio is a business tool and is not intended for people under 18.</p>
    <h3>Changes</h3>
    <p>We will post any changes on this page with a new update date.</p>
    <h3>Contact</h3>
    <p>{mail}</p>
  </>}>
    <p>Social Studio es una herramienta de planeación y publicación de contenido operada por David Marrugo en Cartagena de Indias, Colombia. Ayuda al propietario y a los colaboradores autorizados de un grupo de marcas a planear, crear y programar publicaciones para las cuentas de redes sociales propias de esas marcas. Esta política explica qué datos tratamos y para qué.</p>
    <h2>Datos que recopilamos</h2>
    <ul>
      <li><strong>Datos de las cuentas que autorizas.</strong> Al conectar Instagram, Facebook, TikTok o YouTube con el inicio de sesión oficial de cada plataforma, recibimos los permisos que apruebas: identificador de la cuenta, nombre de usuario o nombre visible, foto de perfil y tokens de acceso y renovación. De TikTok solicitamos <code>user.info.basic</code> y <code>video.publish</code>; antes de cada publicación consultamos además la configuración del creador que entrega TikTok (por ejemplo, las opciones de privacidad disponibles y las interacciones permitidas). De YouTube solicitamos <code>youtube.upload</code> y <code>youtube.readonly</code>, solo para subir los videos que apruebas, mostrar el nombre del canal conectado y consultar el estado de cada video.</li>
      <li><strong>Contenido de las marcas.</strong> Descripciones de marca, sitios web, fotos que subes o enlazas, textos, imágenes generadas, programaciones y resultados de publicación.</li>
      <li><strong>Datos técnicos.</strong> Cookies de sesión necesarias para mantenerte conectado y registros del servidor para seguridad y diagnóstico.</li>
    </ul>
    <p>Nunca pedimos ni guardamos las contraseñas de tus redes sociales.</p>
    <h2>Para qué los usamos</h2>
    <ul>
      <li>Para publicar únicamente el contenido que revisas y apruebas, en la cuenta que conectaste y en el horario que eliges, y para mostrarte el estado de la publicación.</li>
      <li>Para generar y editar imágenes y textos de tus marcas. Las descripciones de marca y fotos de referencia pueden enviarse a nuestro proveedor de IA de imágenes y texto (OpenAI) solo con ese fin.</li>
      <li>Para mantener el servicio seguro y en funcionamiento.</li>
    </ul>
    <p>No vendemos datos personales, no los usamos para publicidad y no compartimos datos de TikTok, Instagram, Facebook o YouTube con terceros distintos de los proveedores que alojan y operan Social Studio.</p>
    <h2>Servicios de la API de YouTube</h2>
    <p>Social Studio usa los servicios de la API de YouTube para publicar videos en el canal que conectas. Al usar esa función aceptas los <a href="https://www.youtube.com/t/terms">Términos del Servicio de YouTube</a>, y Google trata tus datos según la <a href="https://policies.google.com/privacy">Política de privacidad de Google</a>. Guardamos el identificador y el nombre del canal, los tokens cifrados y el título, la descripción, la programación y el estado de cada video que publicas. Al desconectar el canal en Social Studio se revoca nuestro acceso y se borran sus tokens de inmediato. También puedes revocarlo desde <a href="https://security.google.com/settings/security/permissions">la configuración de seguridad de tu cuenta de Google</a>.</p>
    <h2>Proveedores</h2>
    <p>Netlify (alojamiento y funciones), Cloudflare (base de datos y archivos), OpenAI (generación de contenido) y Meta, TikTok y Google/YouTube (las plataformas que conectas).</p>
    <h2>Almacenamiento y seguridad</h2>
    <p>Los tokens de acceso y renovación se cifran (AES) antes de guardarse. Las conexiones usan HTTPS. Una foto aprobada para TikTok solo queda disponible para TikTok mediante un enlace aleatorio y temporal que deja de funcionar cuando la publicación termina, se cancela o vence.</p>
    <h2>Conservación y eliminación</h2>
    <p>Conservamos los datos de una cuenta mientras esté conectada. Puedes desconectar una cuenta de TikTok, Instagram, Facebook o YouTube en cualquier momento desde Social Studio, lo que desactiva sus tokens, y también puedes revocar el acceso desde la configuración de la plataforma (en TikTok: Configuración y privacidad → Seguridad y permisos → Aplicaciones y servicios). Para que eliminemos tus datos escribe a {mail}; los eliminaremos en un plazo de 30 días, salvo lo que debamos conservar por ley.</p>
    <h2>Tus derechos</h2>
    <p>Puedes solicitar acceso, corrección o eliminación de tus datos personales, o retirar tu autorización, escribiendo a {mail}, conforme a la Ley 1581 de 2012 de Colombia.</p>
    <h2>Menores de edad</h2>
    <p>Social Studio es una herramienta para negocios y no está dirigida a menores de 18 años.</p>
    <h2>Cambios</h2>
    <p>Publicaremos cualquier cambio en esta página con una nueva fecha de actualización.</p>
    <h2>Contacto</h2>
    <p>{mail}</p>
  </LegalPage>;
}
