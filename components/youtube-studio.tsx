"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleAlert, CircleCheck, Clapperboard, Clock3, ExternalLink, Link2, RefreshCw } from "lucide-react";
import { fromBogotaInput, notShortReason, PRIVACY_LABELS, suggestDate, suggestDescription, suggestTitle, TITLE_LIMIT, DESCRIPTION_LIMIT, toBogotaInput, type YouTubeJobStatus, type YouTubePrivacy } from "@/lib/youtube-policy";
import styles from "./youtube-studio.module.css";

type Brand = { id: string; name: string; color: string };
type Post = { id: string; brand: string; caption: string; mediaType: string; mediaUrl: string; scheduledAt: string | null; status: string };
type Account = { brandId: string; channelId: string; title: string; expiresAt: number | null };
type Job = { id: string; brandId: string; postId: string; channelId: string; scheduledAt: string; status: YouTubeJobStatus; videoId: string | null; error: string | null };
type Draft = { title: string; description: string; date: string };

const STATUS: Record<YouTubeJobStatus, string> = {
  queued: "Programado", uploading: "Subiendo", processing: "YouTube lo está procesando", published: "Publicado", failed: "No se publicó", uncertain: "Por confirmar", cancelled: "Cancelado",
};
const RESULTS: Record<string, { ok?: boolean; text: string }> = {
  connected: { ok: true, text: "Canal conectado. Ya puedes elegir los reels." },
  cancelled: { text: "Cancelaste la conexión con YouTube." },
  missing_config: { text: "Falta configurar el acceso de Google en Netlify." },
  missing_scope: { text: "Para publicar hay que marcar todos los permisos de YouTube en la pantalla de Google. Conecta de nuevo." },
  no_channel: { text: "Esa cuenta de Google no tiene un canal de YouTube. Créalo en YouTube o entra con la cuenta correcta." },
  channel_taken: { text: "Ese canal ya está conectado a otra de tus marcas. Elige el canal de esta marca en la pantalla de Google." },
  api_disabled: { text: "Falta habilitar YouTube Data API v3 en Google Cloud." },
  invalid_state: { text: "El enlace para conectar venció. Intenta de nuevo." },
  connection_error: { text: "No se pudo conectar el canal. Intenta de nuevo." },
};
const when = (iso: string) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

async function read<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "No se pudo completar la acción.");
  return data;
}
const send = (url: string, method: string, body: unknown) => fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const loadAll = async (signal?: AbortSignal) => {
  const [first, second] = await Promise.all([fetch("/api/youtube/accounts", { cache: "no-store", signal }), fetch("/api/youtube/jobs", { cache: "no-store", signal })]);
  return { ...await read<{ accounts: Account[]; missing: string[] }>(first), ...await read<{ jobs: Job[] }>(second) };
};

export default function YouTubeStudio({ brands, posts }: { brands: Brand[]; posts: Post[] }) {
  const [data, setData] = useState<{ accounts: Account[]; missing: string[]; jobs: Job[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ ok?: boolean; text: string } | null>(null);
  const [chosenBrand, setChosenBrand] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [warnings, setWarnings] = useState<Record<string, string>>({});
  const [privacy, setPrivacy] = useState<YouTubePrivacy>("public");
  const [kids, setKids] = useState(false);
  const [synthetic, setSynthetic] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => { setData(await loadAll()); setError(""); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => loadAll(controller.signal).then(result => { setData(result); setError(""); });
    const params = new URLSearchParams(window.location.search);
    const result = params.get("youtube");
    refresh().then(() => {
      if (!result) return;
      setNotice(RESULTS[result] ?? RESULTS.connection_error);
      if (params.get("brandId")) setChosenBrand(params.get("brandId")!);
      window.history.replaceState(null, "", "/?section=youtube");
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "No se pudo cargar YouTube."); });
    // Los estados cambian solos mientras se sube y se procesa cada video.
    const timer = setInterval(() => { refresh().catch(() => {}); }, 30_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);

  const real = brands.filter(item => !item.id.startsWith("seed-"));
  const reelsOf = (item: Brand) => posts.filter(post => post.brand === item.name && post.mediaType === "Reel" && post.mediaUrl);
  const brand = real.find(item => item.id === chosenBrand) ?? real.find(item => data?.accounts.some(account => account.brandId === item.id)) ?? real.find(item => reelsOf(item).length) ?? real[0];
  const account = data?.accounts.find(item => item.brandId === brand?.id);
  const reels = brand ? reelsOf(brand) : [];
  const jobOf = (post: Post) => data?.jobs.find(job => job.postId === post.id && (!account || job.channelId === account.channelId));
  const isFree = (post: Post) => { const job = jobOf(post); return !job || ["failed", "cancelled", "uncertain"].includes(job.status); };
  const free = account ? reels.filter(isFree) : [];
  const selected = free.filter(post => drafts[post.id]);
  const ready = selected.length > 0 && consent && selected.every(post => drafts[post.id].title.trim() && drafts[post.id].date);

  function draftFor(post: Post, current: Record<string, Draft>): Draft {
    const taken = [...Object.values(current).map(item => item.date), ...(data?.jobs ?? []).filter(job => job.brandId === brand?.id && ["queued", "uploading", "processing"].includes(job.status)).map(job => toBogotaInput(Date.parse(job.scheduledAt)))];
    return { title: suggestTitle(post.caption, post.brand), description: suggestDescription(post.caption), date: suggestDate(post.scheduledAt, taken) };
  }
  function toggle(post: Post) {
    setConsent(false);
    setFailures(current => ({ ...current, [post.id]: "" }));
    setDrafts(current => {
      if (!current[post.id]) return { ...current, [post.id]: draftFor(post, current) };
      const next = { ...current };
      delete next[post.id];
      return next;
    });
  }
  function selectAll() {
    setConsent(false);
    // De la fecha más cercana a la más lejana, para repartir los días en orden.
    const ordered = [...free].sort((a, b) => (a.scheduledAt ?? "9").localeCompare(b.scheduledAt ?? "9"));
    setDrafts(ordered.reduce<Record<string, Draft>>((next, post) => ({ ...next, [post.id]: drafts[post.id] ?? draftFor(post, next) }), {}));
  }
  function edit(id: string, change: Partial<Draft>) { setConsent(false); setDrafts(current => ({ ...current, [id]: { ...current[id], ...change } })); }
  function changeBrand(id: string) { setChosenBrand(id); setDrafts({}); setFailures({}); setConsent(false); setNotice(null); }

  async function act(key: string, work: () => Promise<void>) {
    setBusy(key);
    setNotice(null);
    try { await work(); }
    catch (reason) { setNotice({ text: reason instanceof Error ? reason.message : "No se pudo completar la acción." }); }
    finally { setBusy(""); }
  }
  const schedule = () => act("schedule", async () => {
    const response = await send("/api/youtube/jobs", "POST", {
      brandId: brand!.id, privacy, madeForKids: kids, synthetic, consent,
      items: selected.map(post => ({ postId: post.id, title: drafts[post.id].title, description: drafts[post.id].description, scheduledAt: fromBogotaInput(drafts[post.id].date) })),
    });
    const body = await response.json().catch(() => ({})) as { error?: string; results?: Array<{ postId: string; error?: string }> };
    if (!body.results) throw new Error(body.error ?? "No se pudo programar en YouTube.");
    const failed = body.results.filter(item => item.error);
    const done = body.results.length - failed.length;
    setFailures(Object.fromEntries(failed.map(item => [item.postId, item.error!])));
    setDrafts(current => Object.fromEntries(Object.entries(current).filter(([id]) => failed.some(item => item.postId === id))));
    setConsent(false);
    await load();
    setNotice({ ok: !failed.length, text: `${done ? `${done === 1 ? "1 reel programado" : `${done} reels programados`} en YouTube.` : ""} ${failed.length ? `${failed.length === 1 ? "1 reel no se programó" : `${failed.length} reels no se programaron`}: revisa el motivo en cada uno.` : ""}`.trim() });
  });
  const cancel = (job: Job) => act(job.id, async () => { await read(await send("/api/youtube/jobs", "DELETE", { id: job.id })); await load(); });
  const disconnect = () => {
    if (!window.confirm(`¿Desconectar el canal “${account!.title}”? Se cancelan los Shorts programados; los ya publicados siguen en YouTube. Si Google Drive o SEO usan esta misma cuenta de Google, quizá tengas que volver a conectarlos.`)) return;
    void act("disconnect", async () => { await read(await send("/api/youtube/accounts", "DELETE", { brandId: brand!.id })); setDrafts({}); await load(); });
  };

  return <>
    <div className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> CANALES DE VIDEO</div><h1>YouTube Shorts</h1><p>Publica en YouTube los reels de tus marcas.</p></div></div>

    {!data || !brand ? error ? <div className="empty-state empty-error"><p>{error}</p><button onClick={() => void load().catch(reason => setError(reason.message))}>Intentar de nuevo</button></div>
      : <div className="empty-state"><span className="loader-dot" />Cargando YouTube…</div>
      : <>
        <div className={styles.brands} aria-label="Elegir marca">{real.map(item => {
          const connected = data.accounts.some(row => row.brandId === item.id);
          return <button key={item.id} className={item.id === brand.id ? styles.on : ""} aria-pressed={item.id === brand.id} disabled={Boolean(busy)} title={connected ? "Canal conectado" : "Sin canal conectado"} onClick={() => changeBrand(item.id)}><i style={{ background: item.color }} />{item.name} <b>{reelsOf(item).length}</b>{connected && <CircleCheck size={13} aria-label="Canal conectado" />}</button>;
        })}</div>

        {notice && <p className={`${styles.notice} ${notice.ok ? styles.good : styles.bad}`} role="status">{notice.ok ? <CircleCheck size={15} /> : <CircleAlert size={15} />}{notice.text}</p>}

        <section className={styles.channel}>
          <span className={styles.channelIcon}><Clapperboard size={19} /></span>
          <div><strong>{account ? account.title : `Conecta el canal de ${brand.name}`}</strong>
            <span>{account ? <>Canal de {brand.name}{account.expiresAt ? <em> · Google cortará esta conexión el {when(new Date(account.expiresAt).toISOString())} porque la app de Google está en modo de prueba.</em> : null}</> : data.missing.length ? `Configuración pendiente en Netlify: ${data.missing.join(", ")}.` : "En la pantalla de Google elige la cuenta y después el canal de esta marca."}</span></div>
          {account ? <button className="secondary-button" disabled={Boolean(busy)} onClick={disconnect}>{busy === "disconnect" ? "Desconectando…" : "Desconectar"}</button>
            : <button className="primary-button" disabled={Boolean(busy) || data.missing.length > 0} onClick={() => window.location.assign(new URL(`/api/youtube/connect?brandId=${encodeURIComponent(brand.id)}`, window.location.origin).href)}><Link2 size={15} /> Conectar YouTube</button>}
        </section>

        {!reels.length ? <div className={`empty-state ${styles.empty}`}><div className="empty-icon"><Clapperboard size={20} /></div><strong>{brand.name} no tiene reels</strong><span>Los reels que subas en Crear publicación aparecerán aquí.</span></div>
          : <div className={styles.columns}>
            <section>
              <div className={styles.listHead}><h2>Reels de {brand.name}</h2>{free.length > 1 && <button className="text-button" disabled={Boolean(busy)} onClick={() => selected.length === free.length ? (setDrafts({}), setConsent(false)) : selectAll()}>{selected.length === free.length ? "Quitar selección" : `Elegir los ${free.length} disponibles`}</button>}</div>
              <ul className={styles.grid}>{reels.map(post => {
                const job = jobOf(post);
                const available = Boolean(account) && isFree(post);
                const checked = available && Boolean(drafts[post.id]);
                return <li key={post.id} className={`${styles.card} ${checked ? styles.checked : ""}`}>
                  <video src={post.mediaUrl} controls playsInline preload="metadata" aria-label={`Reel: ${post.caption.slice(0, 60)}`}
                    onLoadedMetadata={event => { const { videoWidth: width, videoHeight: height, duration } = event.currentTarget; const reason = width ? notShortReason({ width, height, duration }) : ""; if (reason) setWarnings(current => ({ ...current, [post.id]: reason })); }} />
                  <div className={styles.body}>
                    <p>{post.caption}</p>
                    <small>Instagram: {post.status === "published" ? "publicado" : post.scheduledAt ? when(post.scheduledAt) : "borrador"}</small>
                    {warnings[post.id] && <small className={styles.warn}>{warnings[post.id]}</small>}
                    {job && job.status !== "cancelled" && <div className={`${styles.state} ${styles[job.status]}`}><strong>{STATUS[job.status]}{job.status === "queued" ? ` · ${when(job.scheduledAt)}` : ""}</strong>{job.error && <span>{job.error}</span>}</div>}
                    {job?.videoId && ["published", "processing", "uncertain"].includes(job.status) && <a href={`https://www.youtube.com/shorts/${job.videoId}`} target="_blank" rel="noreferrer">Ver en YouTube <ExternalLink size={12} /></a>}
                    {job?.status === "queued" && <button className={styles.link} disabled={Boolean(busy)} onClick={() => void cancel(job)}>{busy === job.id ? "Cancelando…" : "Cancelar"}</button>}
                    {available && <button className={styles.pick} aria-pressed={checked} disabled={Boolean(busy)} onClick={() => toggle(post)}>{checked ? "Elegido" : job && job.status !== "cancelled" ? "Programar de nuevo" : "Elegir"}</button>}
                  </div>
                </li>;
              })}</ul>
            </section>

            <aside className={styles.panel} aria-label="Preparar Shorts">
              <h2>{selected.length ? `Preparar ${selected.length === 1 ? "1 Short" : `${selected.length} Shorts`}` : "Preparar Shorts"}</h2>
              {!selected.length ? <p className={styles.hint}>{account ? "Elige uno o varios reels de la lista. Aquí podrás ajustar el título, la descripción y la fecha de cada uno." : "Conecta el canal para poder elegir reels."}</p> : <>
                <div className={styles.items}>{selected.map(post => { const draft = drafts[post.id]; return <div key={post.id} className={styles.item}>
                  <label><span>Título <i>{draft.title.length}/{TITLE_LIMIT}</i></span><input className="field-control" value={draft.title} maxLength={TITLE_LIMIT} disabled={Boolean(busy)} onChange={event => edit(post.id, { title: event.target.value })} /></label>
                  <label><span>Fecha y hora · Bogotá</span><input className="field-control" type="datetime-local" value={draft.date} disabled={Boolean(busy)} onChange={event => edit(post.id, { date: event.target.value })} /></label>
                  <details><summary>Descripción</summary><textarea className="caption-control" aria-label="Descripción" value={draft.description} maxLength={DESCRIPTION_LIMIT} disabled={Boolean(busy)} onChange={event => edit(post.id, { description: event.target.value })} /></details>
                  {failures[post.id] && <p className={styles.failure}>{failures[post.id]}</p>}
                  <button className={styles.link} disabled={Boolean(busy)} onClick={() => toggle(post)}>Quitar</button>
                </div>; })}</div>
                <label className={styles.field}><span>Quién puede verlos</span><select className="field-control" value={privacy} disabled={Boolean(busy)} onChange={event => { setPrivacy(event.target.value as YouTubePrivacy); setConsent(false); }}>{Object.entries(PRIVACY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                <label className={styles.check}><input type="checkbox" checked={kids} disabled={Boolean(busy)} onChange={event => { setKids(event.target.checked); setConsent(false); }} /><span>Están hechos para niños<small>Déjalo sin marcar si el contenido es para el público general. YouTube limita los videos infantiles.</small></span></label>
                <label className={styles.check}><input type="checkbox" checked={synthetic} disabled={Boolean(busy)} onChange={event => { setSynthetic(event.target.checked); setConsent(false); }} /><span>Tienen escenas realistas creadas o alteradas con IA<small>YouTube exige declararlo.</small></span></label>
                <label className={`${styles.check} ${styles.consent}`}><input type="checkbox" checked={consent} disabled={Boolean(busy)} onChange={event => setConsent(event.target.checked)} /><span>Revisé {selected.length === 1 ? "el video" : "los videos"} y autorizo {selected.length === 1 ? "publicarlo" : "publicarlos"} en el canal <b>{account!.title}</b>. Acepto los <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">Términos de YouTube</a>.</span></label>
                <button className="primary-button" disabled={!ready || Boolean(busy)} onClick={() => void schedule()}>{busy === "schedule" ? <><RefreshCw size={15} /> Programando…</> : <><Clock3 size={15} /> Programar {selected.length === 1 ? "el Short" : `${selected.length} Shorts`}</>}</button>
              </>}
            </aside>
          </div>}
        <p className={styles.foot}>Social Studio usa los servicios de la API de YouTube. Consulta la <a href="/privacidad" target="_blank">Política de privacidad</a> y la de <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google</a>.</p>
      </>}
  </>;
}
