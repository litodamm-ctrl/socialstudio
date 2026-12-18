"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, CircleAlert, Clock3, ExternalLink, RefreshCw } from "lucide-react";
import styles from "./metrics-studio.module.css";

type Brand = { id: string; name: string; color: string };
type Channel = "instagram" | "facebook" | "youtube" | "tiktok";
type Item = {
  channel: Channel; externalId: string; postId: string; brand: string; mediaType: string; publishedAt: string; permalink: string | null;
  views: number | null; reach: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null;
  insights: string; error: string | null; fetchedAt: number; caption: string | null; mediaUrl: string | null;
};
type Account = { channel: Channel; brand: string; label: string; followers: number | null; insights: string; error: string | null; fetchedAt: number };
type Run = { status: "running" | "done" | "failed"; startedAt: number; finishedAt: number | null; error: string | null; summary: Record<string, number> | null };
type Data = { items: Item[]; accounts: Account[]; run: Run | null; windowDays: number };

const CHANNELS: Array<{ id: Channel; name: string; color: string }> = [
  { id: "instagram", name: "Instagram", color: "#ee7fac" },
  { id: "facebook", name: "Facebook", color: "#257de0" },
  { id: "youtube", name: "YouTube", color: "#ec4647" },
  { id: "tiktok", name: "TikTok", color: "#17221f" },
];
const CHART_CHANNELS = CHANNELS.filter(channel => channel.id !== "tiktok");
const PERIODS = [7, 30, 90, 180];
const DAY = 86_400_000;

const full = new Intl.NumberFormat("es-CO");
const compact = new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 });
const fmt = (value: number | null | undefined) => value === null || value === undefined ? "—" : full.format(value);
const short = (value: number | null | undefined) => value === null || value === undefined ? "—" : value < 10_000 ? full.format(value) : compact.format(value);
const pct = (value: number | null) => value === null ? "—" : `${(value * 100).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`;
const dateLabel = (ms: number, withYear = false) => new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) }).format(new Date(ms));
const ago = (ms: number) => {
  const minutes = Math.round((Date.now() - ms) / 60_000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `el ${dateLabel(ms)}`;
};

type Totals = { posts: number; views: number; reach: number; interactions: number; likes: number; comments: number; shares: number; saves: number; withViews: number; withReach: number };
const interactionsOf = (item: Item) => (item.likes ?? 0) + (item.comments ?? 0) + (item.shares ?? 0) + (item.saves ?? 0);
function totals(items: Item[]): Totals {
  const t: Totals = { posts: items.length, views: 0, reach: 0, interactions: 0, likes: 0, comments: 0, shares: 0, saves: 0, withViews: 0, withReach: 0 };
  for (const item of items) {
    if (item.views !== null) { t.views += item.views; t.withViews++; }
    if (item.reach !== null) { t.reach += item.reach; t.withReach++; }
    t.likes += item.likes ?? 0; t.comments += item.comments ?? 0; t.shares += item.shares ?? 0; t.saves += item.saves ?? 0;
    t.interactions += interactionsOf(item);
  }
  return t;
}
/** Interacciones sobre alcance; si la red no da alcance, sobre vistas. */
function rate(t: Totals) {
  if (t.withReach && t.reach) return t.interactions / t.reach;
  if (t.withViews && t.views) return t.interactions / t.views;
  return null;
}
function change(current: number, previous: number | null) {
  if (previous === null || previous === 0) return null;
  return (current - previous) / previous;
}

async function read<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "No se pudo completar la acción.");
  return data;
}

export default function MetricsStudio({ brands }: { brands: Brand[] }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [period, setPeriod] = useState(30);
  const [brand, setBrand] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const asked = useRef(false);
  const [now, setNow] = useState(() => Date.now());
  const [width, setWidth] = useState(760);
  // La gráfica se dibuja al ancho real para que las letras del eje no cambien de tamaño.
  const chartRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(entries => setWidth(Math.max(300, Math.round(entries[0].contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const load = useCallback(async () => {
    const next = await read<Data>(await fetch("/api/metrics", { cache: "no-store" }));
    setData(next);
    setNow(Date.now());
    setError("");
    return next;
  }, []);

  const refresh = useCallback(async () => {
    setRequesting(true);
    setError("");
    try {
      await read(await fetch("/api/metrics/refresh", { method: "POST" }));
      setData(current => current ? { ...current, run: { status: "running", startedAt: Date.now(), finishedAt: null, error: null, summary: null } } : current);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo actualizar.");
    } finally {
      setRequesting(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/metrics", { cache: "no-store", signal: controller.signal }).then(response => read<Data>(response)).then(next => {
      setData(next);
      setNow(Date.now());
      // La primera vez no hay nada guardado: se pide la primera actualización sin esperar un clic.
      if (!next.run && !asked.current) { asked.current = true; void refresh(); }
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "No se pudieron leer las métricas."); });
    return () => controller.abort();
  }, [refresh]);

  const running = data?.run?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void load().catch(() => undefined); }, 6000);
    return () => clearInterval(timer);
  }, [running, load]);

  const realBrands = useMemo(() => brands.filter(item => !item.id.startsWith("seed-")), [brands]);
  const brandColor = useCallback((name: string) => realBrands.find(item => item.name === name)?.color ?? "#8d9892", [realBrands]);
  const scoped = useMemo(() => (data?.items ?? []).filter(item => !brand || item.brand === brand), [data, brand]);
  const inRange = useCallback((item: Item, from: number, to: number) => { const t = Date.parse(item.publishedAt); return t >= from && t < to; }, []);
  const current = useMemo(() => scoped.filter(item => inRange(item, now - period * DAY, now + DAY)), [scoped, inRange, now, period]);
  const previousAvailable = data ? period * 2 <= data.windowDays : false;
  const previous = useMemo(() => previousAvailable ? scoped.filter(item => inRange(item, now - 2 * period * DAY, now - period * DAY)) : [], [scoped, inRange, now, period, previousAvailable]);
  const measured = useMemo(() => current.filter(item => item.channel !== "tiktok"), [current]);
  const t = totals(measured);
  const p = previousAvailable ? totals(previous.filter(item => item.channel !== "tiktok")) : null;
  const accounts = (data?.accounts ?? []).filter(item => !brand || item.brand === brand);
  const followers = accounts.reduce((sum, item) => sum + (item.followers ?? 0), 0);

  const byChannel = CHANNELS.map(channel => {
    const list = current.filter(item => item.channel === channel.id);
    const accs = accounts.filter(item => item.channel === channel.id);
    return { ...channel, list, t: totals(list), followers: accs.length ? accs.reduce((sum, item) => sum + (item.followers ?? 0), 0) : null, accounts: accs.length };
  });
  const byBrand = useMemo(() => {
    const names = [...new Set(current.map(item => item.brand))];
    return names.map(name => {
      const list = current.filter(item => item.brand === name && item.channel !== "tiktok");
      const perChannel = CHART_CHANNELS.map(channel => ({ channel, views: totals(list.filter(item => item.channel === channel.id)).views }));
      const best = perChannel.filter(entry => entry.views > 0).sort((a, b) => b.views - a.views)[0];
      return { name, posts: current.filter(item => item.brand === name).length, t: totals(list), best: best?.channel.name ?? null };
    }).sort((a, b) => b.t.views - a.t.views || b.t.interactions - a.t.interactions);
  }, [current]);
  const top = [...measured].sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || interactionsOf(b) - interactionsOf(a)).slice(0, 8);

  // Barras por día (7 y 30 días) o por semana (90 y 180), según la fecha de publicación.
  const buckets = useMemo(() => {
    const size = period <= 30 ? DAY : 7 * DAY;
    const count = Math.ceil(period * DAY / size);
    const end = now + DAY - (now - Date.UTC(1970, 0, 1, 5)) % DAY;
    const list = Array.from({ length: count }, (_, i) => {
      const from = end - (count - i) * size;
      return { from, to: from + size, values: Object.fromEntries(CHART_CHANNELS.map(channel => [channel.id, 0])) as Record<string, number> };
    });
    for (const item of measured) {
      if (item.views === null) continue;
      const time = Date.parse(item.publishedAt);
      const bucket = list.find(entry => time >= entry.from && time < entry.to);
      if (bucket) bucket.values[item.channel] += item.views;
    }
    return { list, weekly: size > DAY };
  }, [measured, period, now]);
  const maxBucket = Math.max(1, ...buckets.list.map(bucket => CHART_CHANNELS.reduce((sum, channel) => sum + bucket.values[channel.id], 0)));
  const ticks = niceTicks(maxBucket);

  const needs = (data?.accounts ?? []).filter(item => item.insights === "needs_permission");
  const needsIg = needs.filter(item => item.channel === "instagram");
  const needsFb = needs.filter(item => item.channel === "facebook");
  const withoutInsights = measured.filter(item => item.insights === "needs_permission").length;
  const ttPosts = byChannel.find(item => item.id === "tiktok")?.list.length ?? 0;

  const lastUpdate = data?.run?.finishedAt ?? null;
  const chartH = 220, padL = 46, padB = 26, barGap = 2;
  const slot = (width - padL) / buckets.list.length;
  const barW = Math.max(4, Math.min(34, slot * 0.62));

  return <>
    <div className="page-heading">
      <div><div className="eyebrow"><span className="eyebrow-line" /> RESULTADOS</div><h1>Métricas</h1><p>Cómo le ha ido a lo que Social Studio publicó en cada red.</p></div>
      <button className="primary-button" disabled={requesting || running} onClick={() => void refresh()}><RefreshCw size={17} className={running ? styles.spin : undefined} /> {running ? "Actualizando…" : "Actualizar métricas"}</button>
    </div>

    <div className={styles.toolbar}>
      <div className={styles.segment} role="group" aria-label="Periodo">
        {PERIODS.map(days => <button key={days} type="button" aria-pressed={period === days} className={period === days ? styles.on : undefined} onClick={() => { setPeriod(days); setHover(null); }}>{days} días</button>)}
      </div>
      <select className="field-control" value={brand} aria-label="Marca" onChange={event => { setBrand(event.target.value); setHover(null); }}>
        <option value="">Todas las marcas</option>
        {realBrands.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}
      </select>
      <span className={styles.updated}><Clock3 size={14} /> {running ? "Consultando las redes; puede tardar unos minutos." : lastUpdate ? `Actualizado ${ago(lastUpdate)}` : "Sin actualizar todavía"}</span>
    </div>

    {error && <p className={`${styles.notice} ${styles.bad}`}><CircleAlert size={15} /> {error}</p>}
    {data?.run?.status === "failed" && data.run.error && <p className={`${styles.notice} ${styles.bad}`}><CircleAlert size={15} /> La última actualización falló: {data.run.error}</p>}
    {needs.length > 0 && <div className={`${styles.notice} ${styles.warn}`}>
      <CircleAlert size={15} />
      <div>
        <strong>Falta renovar permisos para ver alcance y vistas.</strong> Mientras tanto se muestran los me gusta y comentarios.
        <div className={styles.reconnect}>
          {needsIg.map(item => <button key={item.brand} type="button" className="secondary-button" onClick={() => window.location.assign(new URL(`/api/meta/connect?brand=${encodeURIComponent(item.brand)}&renew=1`, window.location.origin).href)}>Instagram · {item.brand}</button>)}
          {needsFb.length > 0 && <button type="button" className="secondary-button" onClick={() => window.location.assign(new URL("/api/meta/facebook/connect", window.location.origin).href)}>Facebook · {needsFb.length === 1 ? needsFb[0].brand : `${needsFb.length} Páginas`}</button>}
        </div>
        <small>En Instagram entra con la cuenta de esa marca; la cuenta no se desconecta. En Facebook, un solo paso reconecta todas las Páginas.</small>
      </div>
    </div>}

    {!data ? <section className={styles.empty}>{error ? "No se pudieron cargar las métricas." : "Cargando métricas…"}</section>
      : !current.length ? <section className={styles.empty}><BarChart3 size={26} /><strong>{running ? "Reuniendo las métricas…" : "No hay publicaciones en este periodo."}</strong><span>{running ? "La primera vez se revisan todas las publicaciones; puede tardar unos minutos." : "Cambia el periodo o la marca."}</span></section>
      : <>
        <section className={styles.tiles} aria-label="Resumen del periodo">
          <Tile label="Publicaciones" value={current.length} delta={p ? change(current.length, previous.length) : null} />
          <Tile label="Vistas" value={t.withViews ? t.views : null} delta={p && t.withViews ? change(t.views, p.views) : null} />
          <Tile label="Alcance" value={t.withReach ? t.reach : null} delta={p && t.withReach ? change(t.reach, p.reach) : null} hint={t.withReach ? undefined : "Requiere reconectar"} />
          <Tile label="Interacciones" value={t.interactions} delta={p ? change(t.interactions, p.interactions) : null} />
          <Tile label="Tasa de interacción" text={pct(rate(t))} />
          <Tile label="Seguidores" value={accounts.length ? followers : null} hint="Hoy, en todas las cuentas" />
        </section>
        {p && <p className={styles.footnote}>Las flechas comparan con los {period} días anteriores.</p>}

        <section className={styles.card}>
          <div className={styles.cardHead}>
            <div><h2>Vistas por {buckets.weekly ? "semana" : "día"} de publicación</h2><p>Instagram, Facebook y YouTube. TikTok se suma cuando aprueben la app.</p></div>
            <ul className={styles.legend}>{CHART_CHANNELS.map(channel => <li key={channel.id}><i style={{ background: channel.color }} />{channel.name}</li>)}</ul>
          </div>
          <div className={styles.chartWrap} ref={chartRef} onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${width} ${chartH + padB}`} role="img" aria-label={`Vistas por ${buckets.weekly ? "semana" : "día"}`} className={styles.chart}>
              {ticks.map(tick => { const y = chartH - (tick / ticks[ticks.length - 1]) * (chartH - 10); return <g key={tick}>
                <line x1={padL} x2={width} y1={y} y2={y} className={tick === 0 ? styles.base : styles.grid} />
                <text x={padL - 8} y={y + 4} textAnchor="end" className={styles.axis}>{short(tick)}</text>
              </g>; })}
              {buckets.list.map((bucket, i) => {
                const x = padL + i * slot + (slot - barW) / 2;
                const scale = (chartH - 10) / ticks[ticks.length - 1];
                let y = chartH;
                const segments = CHART_CHANNELS.filter(channel => bucket.values[channel.id] > 0);
                const every = Math.ceil(buckets.list.length / Math.max(2, Math.floor((width - padL) / 70)));
                const showLabel = (buckets.list.length - 1 - i) % every === 0;
                return <g key={bucket.from} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${dateLabel(bucket.from)}: ${CHART_CHANNELS.map(channel => `${channel.name} ${fmt(bucket.values[channel.id])}`).join(", ")}`}>
                  <rect x={padL + i * slot} y={0} width={slot} height={chartH} fill="transparent" />
                  {hover === i && <rect x={padL + i * slot} y={0} width={slot} height={chartH} className={styles.hoverBand} />}
                  {segments.map((channel, k) => {
                    const h = Math.max(1, bucket.values[channel.id] * scale);
                    y -= h;
                    const top = k === segments.length - 1;
                    const gap = k > 0 ? barGap : 0;
                    return <path key={channel.id} d={barPath(x, y, barW, h - gap, top ? Math.min(4, barW / 2, h / 2) : 0)} fill={channel.color} />;
                  })}
                  {showLabel && <text x={i === buckets.list.length - 1 ? Math.min(x + barW / 2, width) : x + barW / 2} y={chartH + 18} textAnchor={i === buckets.list.length - 1 && x + barW / 2 + 30 > width ? "end" : "middle"} className={styles.axis}>{dateLabel(bucket.from)}</text>}
                </g>;
              })}
            </svg>
            {hover !== null && buckets.list[hover] && <div className={styles.tooltip} style={padL + (hover + 1) * slot + 190 <= width ? { left: padL + (hover + 1) * slot + 6 } : { left: Math.max(0, padL + hover * slot - 196) }}>
              <strong>{buckets.weekly ? `Semana del ${dateLabel(buckets.list[hover].from)}` : dateLabel(buckets.list[hover].from, true)}</strong>
              {CHART_CHANNELS.map(channel => <span key={channel.id}><i style={{ background: channel.color }} />{channel.name}<b>{fmt(buckets.list[hover].values[channel.id])}</b></span>)}
              <span className={styles.total}>Total<b>{fmt(CHART_CHANNELS.reduce((sum, channel) => sum + buckets.list[hover].values[channel.id], 0))}</b></span>
            </div>}
          </div>
          {withoutInsights > 0 && <p className={styles.footnote}>{withoutInsights} {withoutInsights === 1 ? "publicación aún no tiene" : "publicaciones aún no tienen"} vistas porque su cuenta falta por reconectar.</p>}
        </section>

        <section className={styles.card}>
          <div className={styles.cardHead}><div><h2>Por red</h2><p>Totales de las publicaciones del periodo.</p></div></div>
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Red</th><th>Publicaciones</th><th>Vistas</th><th>Alcance</th><th>Me gusta</th><th>Comentarios</th><th>Compartidos</th><th>Guardados</th><th>Vistas por publicación</th><th>Interacción</th><th>Seguidores</th></tr></thead>
            <tbody>{byChannel.map(row => row.id === "tiktok"
              ? <tr key={row.id}><th><i style={{ background: row.color }} />{row.name}</th><td>{fmt(ttPosts)}</td><td colSpan={9} className={styles.pending}>{row.accounts ? "Las estadísticas llegan cuando TikTok apruebe la app; ahora solo se cuentan las publicaciones." : "Sin cuentas conectadas."}</td></tr>
              : <tr key={row.id}><th><i style={{ background: row.color }} />{row.name}</th>
                <td>{fmt(row.list.length)}</td>
                <td>{row.t.withViews ? fmt(row.t.views) : "—"}</td>
                <td>{row.t.withReach ? fmt(row.t.reach) : "—"}</td>
                <td>{fmt(row.t.likes)}</td>
                <td>{fmt(row.t.comments)}</td>
                <td>{row.id === "youtube" ? "—" : fmt(row.t.shares)}</td>
                <td>{row.id === "instagram" ? fmt(row.t.saves) : "—"}</td>
                <td>{row.t.withViews ? fmt(Math.round(row.t.views / row.t.withViews)) : "—"}</td>
                <td>{pct(rate(row.t))}</td>
                <td>{fmt(row.followers)}</td>
              </tr>)}</tbody>
          </table></div>
        </section>

        {!brand && byBrand.length > 1 && <section className={styles.card}>
          <div className={styles.cardHead}><div><h2>Por marca</h2><p>Ordenadas por vistas. TikTok se cuenta en publicaciones.</p></div></div>
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Marca</th><th>Publicaciones</th><th>Vistas</th><th>Alcance</th><th>Interacciones</th><th>Interacción</th><th>Red con más vistas</th></tr></thead>
            <tbody>{byBrand.map(row => <tr key={row.name}>
              <th><i style={{ background: brandColor(row.name) }} /><button type="button" className={styles.brandLink} onClick={() => setBrand(row.name)}>{row.name}</button></th>
              <td>{fmt(row.posts)}</td><td>{row.t.withViews ? fmt(row.t.views) : "—"}</td><td>{row.t.withReach ? fmt(row.t.reach) : "—"}</td>
              <td>{fmt(row.t.interactions)}</td><td>{pct(rate(row.t))}</td><td>{row.best ?? "—"}</td>
            </tr>)}</tbody>
          </table></div>
        </section>}

        {top.length > 0 && <section className={styles.card}>
          <div className={styles.cardHead}><div><h2>Mejores publicaciones</h2><p>Las de más vistas del periodo.</p></div></div>
          <ol className={styles.top}>{top.map(item => {
            const channel = CHANNELS.find(entry => entry.id === item.channel)!;
            return <li key={`${item.channel}-${item.externalId}`}>
              <div className={styles.thumb}>{item.mediaUrl ? item.mediaType === "Reel"
                ? <video src={item.mediaUrl} muted playsInline preload="metadata" aria-label={`Reel de ${item.brand}`} />
                // eslint-disable-next-line @next/next/no-img-element
                : <img src={item.mediaUrl} alt={`Publicación de ${item.brand}`} loading="lazy" /> : null}</div>
              <div className={styles.topBody}>
                <div className={styles.topMeta}><span className={styles.chip}><i style={{ background: channel.color }} />{channel.name}</span><span>{item.brand}</span><span>{item.mediaType}</span><span>{dateLabel(Date.parse(item.publishedAt))}</span></div>
                <p>{item.caption || "Sin texto"}</p>
                <dl className={styles.stats}>
                  <div><dt>Vistas</dt><dd>{fmt(item.views)}</dd></div>
                  <div><dt>Alcance</dt><dd>{fmt(item.reach)}</dd></div>
                  <div><dt>Me gusta</dt><dd>{fmt(item.likes)}</dd></div>
                  <div><dt>Comentarios</dt><dd>{fmt(item.comments)}</dd></div>
                </dl>
              </div>
              {item.permalink && <a className={styles.open} href={item.permalink} target="_blank" rel="noreferrer">Ver <ExternalLink size={13} /></a>}
            </li>;
          })}</ol>
        </section>}
        <p className={styles.footnote}>Se cuentan las publicaciones hechas desde Social Studio en los últimos {data.windowDays} días. Las cifras se actualizan solas cada mañana; las historias de Instagram solo dan estadísticas durante sus 24 horas.</p>
      </>}
  </>;
}

function Tile({ label, value, text, delta, hint }: { label: string; value?: number | null; text?: string; delta?: number | null; hint?: string }) {
  return <div className={styles.tile}>
    <span>{label}</span>
    <strong>{text ?? short(value)}</strong>
    {delta !== null && delta !== undefined ? <small className={delta >= 0 ? styles.up : styles.down}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta * 100).toLocaleString("es-CO", { maximumFractionDigits: 0 })} %</small> : hint ? <small>{hint}</small> : null}
  </div>;
}

/** Barra con esquinas redondeadas solo arriba, apoyada en la línea base. */
function barPath(x: number, y: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  if (!r) return `M${x},${y}h${w}v${h}h${-w}z`;
  return `M${x},${y + h}v${-(h - r)}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - r}z`;
}

/** Marcas del eje con números redondos (1, 2, 2,5 o 5 por potencia de diez). */
export function niceTicks(max: number) {
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map(f => f * power).find(s => s >= raw) ?? 10 * power;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const out: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v));
  return out;
}
