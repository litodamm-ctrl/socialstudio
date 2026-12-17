# YouTube Shorts

Cada marca conecta su canal de YouTube y publica ahí los reels (MP4) guardados en Social Studio. YouTube clasifica solo como Short lo vertical o cuadrado de hasta 3 minutos; la pantalla avisa si un reel no califica.

## Activación

Usa el mismo proyecto de Google Cloud que Drive y Search Console (`GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`). No hay variables nuevas.

1. En Google Cloud, habilita **YouTube Data API v3**.
2. En el cliente OAuth, agrega el URI de redirección `https://socialstudioig.netlify.app/api/youtube/callback`.
3. En Google Auth Platform, la app debe estar publicada (**In production**). En modo **Testing**, Google vence cada conexión a los 7 días y solo entran los usuarios de prueba; la pantalla avisa la fecha si Google la informa. Con la app publicada y sin verificar, Google muestra una advertencia al conectar ("Google no verificó esta app") que el propietario puede aceptar.
4. En Social Studio: YouTube Shorts → marca → Conectar YouTube. En la pantalla de Google elige la cuenta, el canal de la marca y todos los permisos.

Permisos: `youtube.upload` (subir) y `youtube.readonly` (nombre del canal y estado de los videos).

## Límites de YouTube

- Cupo por defecto: 100 subidas al día para todo el proyecto. Cada canal tiene además su propio límite diario.
- Desde el 2 de noviembre de 2026 los proyectos sin auditar ya no publican solo en privado ([historial de la API](https://developers.google.com/youtube/v3/revision_history)). Si YouTube igual deja un video en privado, la pieza lo muestra.
- YouTube exige declarar si el video está hecho para niños y si contiene escenas realistas creadas o alteradas con IA.

## Cómo publica

- La cola (`youtube_jobs`) es independiente de Instagram, Facebook y TikTok. Cancelar en una red no cancela en las demás.
- El título sale de la primera frase del texto de Instagram. La fecha sugerida es la de Instagram si no ha pasado; si ya pasó, el siguiente día libre a las 6:00 p. m.
- La subida es reanudable: la sesión se guarda cifrada antes de enviar el video. Si se corta la red, el siguiente intento consulta qué recibió YouTube y continúa desde ahí, sin duplicar. Tras seis intentos queda en "No se publicó" o "Por confirmar".
- Estados: `queued` → `uploading` → `processing` → `published`. `failed` es un rechazo definitivo y `uncertain` pide revisar YouTube Studio. Ambos se pueden programar de nuevo.
- Antes de subir se comprueba que la marca y el canal sigan conectados y que el reel no haya cambiado. Si la fecha pasó hace más de 24 horas, no se envía.
- Desconectar revoca el permiso en Google, borra los tokens y cancela lo programado. Google puede revocar también Drive o Search Console si usan la misma cuenta.

## Pruebas

`node --test lib/youtube.test.mjs` cubre conexión, validación, concurrencia, reanudación, rechazos y desconexión con un YouTube simulado. No publica nada real.
