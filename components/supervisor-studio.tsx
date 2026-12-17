"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bot, Check, CheckCircle2, Info, RefreshCw, Send, Sunrise, Trash2, X, XCircle, Zap } from "lucide-react";
import type { BrandReport, ProductionSnapshot, SupervisorAlert } from "@/lib/supervisor";
import styles from "./supervisor-studio.module.css";

type Action = { id: string; type: string; summary: string; cost: string | null; status: string; result: string | null };
type Turn = { id: string; question: string; status: string; answer: string | null; error: string | null; kind?: string; created_at: number; actions?: Action[] };
type Settings = { dailyReport: boolean; autoRepair: boolean };
type Data = { snapshot: ProductionSnapshot; history: Turn[]; settings?: Settings };

const SUGGESTIONS = [
  "Haz una revisión completa y propón arreglos",
  "¿Cómo va la producción de todas las marcas?",
  "¿Qué falló esta semana? Propón cómo resolverlo",
  "Rellena los huecos de las próximas dos semanas",
  "¿Qué se publica mañana en cada marca?",
];
const ACTION_STATUS: Record<string, string> = {
  executed: "Hecho", dismissed: "Descartada", failed: "No se pudo", expired: "Venció", executing: "Ejecutando…",
};

const dayLabel = (date: string | null) => date
  ? new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00Z`))
  : "—";
const momentLabel = (at: string | null) => at
  ? new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(at))
  : "—";

async function read<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(data.error ?? "No se pudo completar la solicitud.");
  return data as T;
}

/** Texto simple con listas y negritas, sin interpretar HTML. */
function Answer({ text }: { text: string }) {
  const blocks: Array<{ list: boolean; lines: string[] }> = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) { blocks.push({ list: false, lines: [] }); continue; }
    const item = /^\s*(?:[-*•]|\d+[.)])\s+/.test(line);
    const last = blocks.at(-1);
    if (last && last.list === item && last.lines.length) last.lines.push(item ? line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "") : line);
    else blocks.push({ list: item, lines: [item ? line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "") : line] });
  }
  const inline = (value: string) => value.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : <span key={index}>{part.replace(/^#+\s*/, "")}</span>);
  return <div className={styles.answer}>{blocks.filter(block => block.lines.length).map((block, index) => block.list
    ? <ul key={index}>{block.lines.map((line, item) => <li key={item}>{inline(line)}</li>)}</ul>
    : <p key={index}>{block.lines.map((line, item) => <span key={item}>{item > 0 && <br />}{inline(line)}</span>)}</p>)}</div>;
}

function AlertIcon({ level }: { level: SupervisorAlert["level"] }) {
  if (level === "error") return <XCircle size={16} />;
  if (level === "warning") return <AlertTriangle size={16} />;
  return <Info size={16} />;
}

function ActionCard({ action, busy, onDecide }: { action: Action; busy: boolean; onDecide: (decision: "confirm" | "dismiss") => void }) {
  const tone = action.status === "executed" ? styles.actionDone : action.status === "failed" ? styles.actionFailed : action.status === "proposed" ? styles.actionOpen : styles.actionClosed;
  return (
    <div className={`${styles.action} ${tone}`}>
      <div className={styles.actionBody}>
        <Zap size={14} />
        <div>
          <strong>{action.summary}</strong>
          {action.cost && action.status === "proposed" && <small>{action.cost}</small>}
          {action.result && <small className={styles.actionResult}>{action.result}</small>}
        </div>
      </div>
      {action.status === "proposed"
        ? <div className={styles.actionButtons}>
            <button className="primary-button" disabled={busy} onClick={() => onDecide("confirm")}><Check size={14} /> Confirmar</button>
            <button className="secondary-button" disabled={busy} onClick={() => onDecide("dismiss")}><X size={14} /> Descartar</button>
          </div>
        : <span className={styles.actionStatus}>{ACTION_STATUS[action.status] ?? action.status}</span>}
    </div>
  );
}

function pilotLabel(brand: BrandReport) {
  if (!brand.autopilot.enabled) return { text: "Piloto apagado", tone: styles.muted };
  if (!brand.autopilot.running) return { text: "Piloto detenido", tone: styles.bad };
  if (brand.production.processing) return { text: "Generando", tone: styles.busy };
  if (brand.production.pending) return { text: `${brand.production.pending} por generar`, tone: styles.busy };
  return { text: "Al día", tone: styles.good };
}

export default function SupervisorStudio() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState("");
  const [deciding, setDeciding] = useState("");
  const threadEnd = useRef<HTMLDivElement>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await read<Data>(await fetch("/api/supervisor", { cache: "no-store", signal }));
    setData(result);
    setError("");
    return result;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => fetch("/api/supervisor", { cache: "no-store", signal: controller.signal }).then(read<Data>);
    refresh().then(result => { setData(result); setError(""); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "No se pudo cargar."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    // El estado cambia solo mientras trabajan los agentes: se actualiza cada minuto.
    const timer = setInterval(() => { refresh().then(setData).catch(() => {}); }, 60_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, []);

  const turnCount = data?.history.length ?? 0;
  useEffect(() => { threadEnd.current?.scrollIntoView({ block: "nearest" }); }, [turnCount, asking]);

  const ask = useCallback(async (value: string) => {
    const text = value.trim();
    if (text.length < 3 || asking) return;
    setAsking(true);
    setAskError("");
    const pendingTurn: Turn = { id: "pending", question: text, status: "pending", answer: null, error: null, created_at: Date.now() };
    setData(current => current ? { ...current, history: [...current.history, pendingTurn] } : current);
    setQuestion("");
    try {
      const { jobId } = await read<{ jobId: string }>(await fetch("/api/supervisor", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: text }),
      }));
      const started = Date.now();
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 2500));
        const job = await read<Turn>(await fetch(`/api/supervisor?jobId=${encodeURIComponent(jobId)}`, { cache: "no-store" }));
        if (job.status === "completed" || job.status === "failed" || Date.now() - started > 4 * 60_000) {
          if (job.status !== "completed") setAskError(job.error ?? "El jefe de agentes no respondió a tiempo.");
          break;
        }
      }
      await load();
    } catch (reason) {
      setAskError(reason instanceof Error ? reason.message : "No se pudo enviar la pregunta.");
      setData(current => current ? { ...current, history: current.history.filter(turn => turn.id !== "pending") } : current);
      setQuestion(text);
    } finally {
      setAsking(false);
    }
  }, [asking, load]);

  const clearHistory = useCallback(async () => {
    try {
      await read(await fetch("/api/supervisor", { method: "DELETE" }));
      await load();
    } catch (reason) { setAskError(reason instanceof Error ? reason.message : "No se pudo borrar el historial."); }
  }, [load]);

  const decide = useCallback(async (actionId: string, decision: "confirm" | "dismiss") => {
    setDeciding(actionId);
    setAskError("");
    const patch = (changes: Partial<Action>) => setData(current => current ? { ...current, history: current.history.map(turn => ({
      ...turn, actions: turn.actions?.map(action => action.id === actionId ? { ...action, ...changes } : action),
    })) } : current);
    if (decision === "confirm") patch({ status: "executing" });
    try {
      const result = await read<{ status: string; result: string | null }>(await fetch(`/api/supervisor/actions/${encodeURIComponent(actionId)}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision }),
      }));
      patch(result);
      void load().catch(() => {});
    } catch (reason) {
      patch({ status: "proposed" });
      setAskError(reason instanceof Error ? reason.message : "No se pudo completar la acción.");
      void load().catch(() => {});
    } finally {
      setDeciding("");
    }
  }, [load]);

  const changeSetting = useCallback(async (changes: Partial<Settings>) => {
    setData(current => current?.settings ? { ...current, settings: { ...current.settings, ...changes } } : current);
    try {
      const { settings } = await read<{ settings: Settings }>(await fetch("/api/supervisor", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(changes),
      }));
      setData(current => current ? { ...current, settings } : current);
    } catch (reason) {
      setAskError(reason instanceof Error ? reason.message : "No se pudo guardar el ajuste.");
      void load().catch(() => {});
    }
  }, [load]);

  const snapshot = data?.snapshot;
  const totals = snapshot?.totals;
  const history = data?.history ?? [];

  return (
    <div className={styles.wrap}>
      <div className="page-heading">
        <div>
          <div className="eyebrow"><span className="eyebrow-line" /> SUPERVISIÓN</div>
          <h1>Jefe de agentes</h1>
          <p>Vigila la fabricación y publicación de todas tus marcas, tengan o no cuentas vinculadas.</p>
        </div>
        <button className="secondary-button" disabled={loading} onClick={() => { setLoading(true); void load().catch(reason => setError(reason instanceof Error ? reason.message : "No se pudo cargar.")).finally(() => setLoading(false)); }}>
          <RefreshCw size={16} /> Actualizar
        </button>
      </div>

      {error && <div className="agent-error">{error}</div>}
      {loading && !snapshot && <div className="empty-state"><span className="loader-dot" /><span>Revisando a los agentes…</span></div>}

      {snapshot && totals && <>
        <section className={styles.stats} aria-label="Resumen">
          <div><span>Marcas</span><strong>{totals.brands}</strong><small>{totals.instagramConnected} con Instagram</small></div>
          <div><span>Piloto en marcha</span><strong>{totals.autopilotRunning}</strong><small>de {totals.autopilotEnabled} activados</small></div>
          <div><span>Piezas por generar</span><strong>{totals.piecesPending}</strong><small>{totals.activeWorkers ? `${totals.activeWorkers} ${totals.activeWorkers === 1 ? "agente trabajando" : "agentes trabajando"} ahora` : "Ningún agente trabajando ahora"}</small></div>
          <div className={totals.piecesFailed ? styles.statBad : ""}><span>Con error</span><strong>{totals.piecesFailed}</strong><small>piezas futuras sin generar</small></div>
          <div><span>Próximos 7 días</span><strong>{totals.scheduledNext7}</strong><small>feed e historias programadas</small></div>
          <div className={totals.publishFailedLast7 ? styles.statBad : ""}><span>Publicadas · 7 días</span><strong>{totals.publishedLast7}</strong><small>{totals.publishFailedLast7 === 1 ? "1 fallida" : `${totals.publishFailedLast7} fallidas`}</small></div>
        </section>
        <p className={styles.stamp}>Última pieza generada: {momentLabel(totals.lastGeneratedAt)} · Estado leído: {momentLabel(snapshot.generatedAt)}</p>

        <div className={styles.columns}>
          <div className={styles.left}>
            <section className={styles.panel}>
              <div className="panel-heading"><div><h2>Alertas</h2><p>Lo que necesita tu atención, de lo más grave a lo más leve.</p></div></div>
              {snapshot.alerts.length ? <ul className={styles.alerts}>{snapshot.alerts.map((alert, index) => (
                <li key={index} className={styles[alert.level]}><AlertIcon level={alert.level} /><span>{alert.brand && <strong>{alert.brand}: </strong>}{alert.message}</span></li>
              ))}</ul> : <div className={styles.allGood}><CheckCircle2 size={18} /> Sin alertas: todos los agentes están al día.</div>}
            </section>

            <section className={styles.panel}>
              <div className="panel-heading"><div><h2>Producción por marca</h2><p>Contenido del piloto automático y publicación en Instagram.</p></div></div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>Marca</th><th>Cuentas</th><th>Piloto</th><th>Feed listo hasta</th><th>Historias hasta</th><th>Próx. 7 días</th><th>Huecos 14 días</th><th>Publicadas 7 d</th></tr></thead>
                  <tbody>{snapshot.brands.map(brand => {
                    const pilot = pilotLabel(brand);
                    return <tr key={brand.name}>
                      <td><span className={styles.brandCell}><span className="account-dot" style={{ background: brand.color }}>{brand.initials}</span>{brand.name}</span></td>
                      <td><span className={styles.chips}>
                        <span className={brand.accounts.instagram ? styles.chipOn : styles.chipOff} title={brand.accounts.instagram ? `@${brand.accounts.instagram}` : "Instagram sin conectar"}>IG</span>
                        <span className={brand.accounts.facebook ? styles.chipOn : styles.chipOff} title={brand.accounts.facebook ?? "Facebook sin conectar"}>FB</span>
                        <span className={brand.accounts.tiktok ? styles.chipOn : styles.chipOff} title={brand.accounts.tiktok ?? "TikTok sin conectar"}>TT</span>
                        <span className={brand.accounts.youtube ? styles.chipOn : styles.chipOff} title={brand.accounts.youtube ?? "YouTube sin conectar"}>YT</span>
                      </span></td>
                      <td><span className={`${styles.pill} ${pilot.tone}`} title={brand.autopilot.blockers.join(" ")}>{pilot.text}</span>{brand.production.failed > 0 && <small className={styles.failNote}>{brand.production.failed} con error</small>}</td>
                      <td>{dayLabel(brand.production.feedReadyThrough)}</td>
                      <td>{brand.autopilot.stories ? dayLabel(brand.production.storiesReadyThrough) : "—"}</td>
                      <td>{brand.calendar.feedNext7} feed · {brand.calendar.storiesNext7} hist.</td>
                      <td className={brand.calendar.gapsNext14.length ? styles.warnText : ""}>{brand.autopilot.enabled ? brand.calendar.gapsNext14.length : "—"}</td>
                      <td>{brand.publishing.publishedLast7}{brand.publishing.failedLast7 > 0 && <span className={styles.warnText}> · {brand.publishing.failedLast7} {brand.publishing.failedLast7 === 1 ? "fallida" : "fallidas"}</span>}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
              {!snapshot.brands.length && <div className="empty-state"><strong>Aún no hay marcas activas.</strong></div>}
            </section>
          </div>

          <section className={`${styles.panel} ${styles.chat}`} aria-label="Conversación con el jefe de agentes">
            <div className="panel-heading">
              <div><h2><Bot size={16} /> Pregúntale al jefe</h2><p>Consulta el estado real, revisa detalles y propone acciones.</p></div>
              {history.length > 0 && <button className="text-button" disabled={asking} onClick={() => void clearHistory()}><Trash2 size={14} /> Borrar</button>}
            </div>
            {data?.settings && <div className={styles.settings}>
              <label className="autopilot-toggle"><input type="checkbox" checked={data.settings.dailyReport} onChange={event => void changeSetting({ dailyReport: event.target.checked })} />
                <span><strong>Revisión diaria a las 7:00 a. m.</strong><small>El jefe revisa todas las marcas, deja un informe aquí y propone arreglos.</small></span></label>
              <label className="autopilot-toggle"><input type="checkbox" checked={data.settings.autoRepair} onChange={event => void changeSetting({ autoRepair: event.target.checked })} />
                <span><strong>Reparar solo las piezas con error</strong><small>En la revisión diaria vuelve a generar las piezas futuras que fallaron, salvo si faltan créditos. Usa créditos de IA.</small></span></label>
            </div>}
            <div className={styles.thread}>
              {!history.length && <div className={styles.suggestions}>
                {SUGGESTIONS.map(item => <button key={item} disabled={asking} onClick={() => void ask(item)}>{item}</button>)}
              </div>}
              {history.map(turn => <div key={turn.id} className={styles.turn}>
                {turn.kind === "daily"
                  ? <div className={styles.dailyLabel}><Sunrise size={14} /> {turn.question}</div>
                  : <div className={styles.question}>{turn.question}</div>}
                {turn.status === "completed" && turn.answer ? <Answer text={turn.answer} />
                  : turn.status === "failed" ? <div className="agent-error">{turn.error ?? "No se obtuvo respuesta."}</div>
                  : <div className={styles.thinking}><span className="loader-dot" /> Revisando a los agentes…</div>}
                {turn.actions?.map(action => <ActionCard key={action.id} action={action} busy={Boolean(deciding)} onDecide={decision => void decide(action.id, decision)} />)}
              </div>)}
              <div ref={threadEnd} />
            </div>
            {askError && <div className="agent-error">{askError}</div>}
            <form className={styles.composer} onSubmit={event => { event.preventDefault(); void ask(question); }}>
              <textarea className="field-control" rows={2} maxLength={800} value={question} disabled={asking}
                placeholder="Ej.: Pausa el piloto de FitZone o mueve la publicación de mañana a las 7 p. m."
                onChange={event => setQuestion(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(question); } }} />
              <button className="primary-button" type="submit" disabled={asking || question.trim().length < 3} aria-label="Enviar pregunta"><Send size={16} /></button>
            </form>
            <small className={styles.note}>Cada pregunta usa créditos de IA. El jefe propone acciones y solo se ejecutan cuando las confirmas.</small>
          </section>
        </div>
      </>}
    </div>
  );
}
