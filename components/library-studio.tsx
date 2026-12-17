"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { CircleAlert, FileText, ImageOff, Images, Search, Trash2, Upload, X } from "lucide-react";
import { ASSET_ACCEPT, uploadBrandAsset } from "@/lib/brand-asset-upload";
import { assetKind, ignoredByAgent, isLogoName, matchesSearch, needsProject, projectLabel, type AssetKind, type LibraryAsset } from "@/lib/library";
import styles from "./library-studio.module.css";

type Brand = { id: string; name: string; color: string; initials: string; websiteUrls: string[]; driveConnected: boolean };
type PostFormat = "Imagen" | "Historia";
type Props = {
  brands: Brand[];
  notify: (message: string) => void;
  compose: (brand: string, mediaUrl: string, format: PostFormat) => void;
};

const PAGE = 48;
const KINDS: Array<{ value: "" | AssetKind; label: string }> = [
  { value: "", label: "Todo" }, { value: "photo", label: "Fotos" }, { value: "logo", label: "Logos" }, { value: "document", label: "Documentos" },
];

async function read<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "No se pudo completar la acción.");
  return data;
}
const message = (reason: unknown, fallback: string) => reason instanceof Error ? reason.message : fallback;
const weight = (size: number) => size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
const assetUrl = (asset: LibraryAsset) => `/api/brands/${asset.brandId}/assets/${asset.id}`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
// Con una sola web no hay nada que elegir: los archivos quedan en ese proyecto.
const defaultProject = (brand?: Brand) => brand && needsProject(brand) && brand.websiteUrls.length === 1 ? brand.websiteUrls[0] : "";

function Thumb({ asset }: { asset: LibraryAsset }) {
  const [failed, setFailed] = useState(false);
  const isImage = asset.contentType.startsWith("image/");
  return <a className={styles.thumb} href={assetUrl(asset)} target="_blank" rel="noreferrer" title="Abrir el original">
    {isImage && !failed
      ? <Image src={`${assetUrl(asset)}?thumb=1`} alt={asset.name} width={480} height={480} unoptimized onError={() => setFailed(true)} className={assetKind(asset) === "logo" ? styles.contain : ""} />
      : <span className={styles.placeholder}>{isImage ? <ImageOff size={24} /> : <FileText size={26} />}<small>{isImage ? "Sin vista previa" : asset.contentType === "application/pdf" ? "PDF" : "Texto"}</small></span>}
  </a>;
}

export default function LibraryStudio({ brands, notify, compose }: Props) {
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [brandId, setBrandId] = useState("");
  const [kind, setKind] = useState<"" | AssetKind>("");
  const [query, setQuery] = useState("");
  const [onlyIgnored, setOnlyIgnored] = useState(false);
  const [visible, setVisible] = useState(PAGE);
  const [busy, setBusy] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadBrandId, setUploadBrandId] = useState("");
  const [project, setProject] = useState("");
  const [progress, setProgress] = useState("");
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/library", { cache: "no-store", signal: controller.signal }).then(read<{ assets: LibraryAsset[] }>)
      .then(result => { setAssets(result.assets); setError(""); })
      .catch(reason => { if (!controller.signal.aborted) setError(message(reason, "No se pudo cargar la biblioteca.")); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  const brandById = useMemo(() => new Map(brands.map(item => [item.id, item])), [brands]);
  const isIgnored = (asset: LibraryAsset) => { const owner = brandById.get(asset.brandId); return Boolean(owner && ignoredByAgent(asset, owner)); };
  const selected = brandById.get(brandId);
  const inBrand = assets.filter(asset => !brandId || asset.brandId === brandId);
  const ignored = inBrand.filter(isIgnored);
  const showIgnored = onlyIgnored && ignored.length > 0;
  const matching = inBrand.filter(asset => (!kind || assetKind(asset) === kind) && (!showIgnored || isIgnored(asset)) && matchesSearch(asset.name, query));
  const withoutPhotos = brands.filter(item => !assets.some(asset => asset.brandId === item.id && assetKind(asset) === "photo"));
  const uploadBrand = brandById.get(uploadBrandId);
  // La página arranca con marcas de muestra hasta que llegan las reales.
  const ready = !brands.some(item => item.id.startsWith("seed-"));

  function selectBrand(id: string) { setBrandId(id); setVisible(PAGE); setOnlyIgnored(false); }

  function openUpload(id = brandId) {
    setUploadBrandId(id);
    setProject(defaultProject(brandById.get(id)));
    setUploadErrors([]);
    setUploadOpen(true);
  }

  async function upload(files: File[]) {
    if (fileInput.current) fileInput.current.value = "";
    if (!files.length || !uploadBrand) return;
    const target = uploadBrand;
    const sourceUrl = project;
    const failures: string[] = [];
    setUploadErrors([]);
    for (const [index, file] of files.entries()) {
      setProgress(`Subiendo ${index + 1} de ${files.length}: ${file.name}`);
      try {
        const asset = await uploadBrandAsset(target.id, file, sourceUrl);
        setAssets(current => [{ ...asset, brandId: target.id, brand: target.name, sourceUrl, createdAt: asset.createdAt ?? Date.now(), uses: 0, lastUsed: null }, ...current]);
      } catch (reason) { failures.push(`${file.name}: ${message(reason, "no se pudo cargar.")}`); }
    }
    setProgress("");
    setUploadErrors(failures);
    const added = files.length - failures.length;
    if (added) {
      setKind(""); setQuery("");
      if (brandId && brandId !== target.id) selectBrand(target.id);
      notify(`${plural(added, "archivo agregado", "archivos agregados")} a ${target.name}.`);
    }
    if (!failures.length) setUploadOpen(false);
  }

  async function putInPost(asset: LibraryAsset, postFormat: PostFormat) {
    setBusy(`${asset.id}:${postFormat}`);
    try {
      const result = await read<{ mediaUrl: string; adjustment: "none" | "cropped" | "framed" }>(await fetch(`${assetUrl(asset)}/use`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: postFormat }),
      }));
      compose(asset.brand, result.mediaUrl, postFormat);
      notify(result.adjustment === "cropped" ? "Recortamos un borde mínimo para que la foto quepa en el feed de Instagram. Revisa la vista previa."
        : result.adjustment === "framed" ? `La foto no tiene la proporción ${postFormat === "Historia" ? "de una historia" : "del feed"}: la dejamos completa sobre un fondo desenfocado. Revisa la vista previa.` : "");
    } catch (reason) { notify(message(reason, "No se pudo preparar la foto.")); }
    finally { setBusy(""); }
  }

  async function assignProject(asset: LibraryAsset, sourceUrl: string) {
    setBusy(`${asset.id}:project`);
    try {
      await read(await fetch(assetUrl(asset), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceUrl }) }));
      setAssets(current => current.map(item => item.id === asset.id ? { ...item, sourceUrl } : item));
    } catch (reason) { notify(message(reason, "No se pudo cambiar el proyecto.")); }
    finally { setBusy(""); }
  }

  async function remove(asset: LibraryAsset) {
    if (!window.confirm(`¿Borrar “${asset.name}” de ${asset.brand}? No se puede deshacer. El agente dejará de usarlo; las publicaciones ya creadas no cambian.`)) return;
    setBusy(`${asset.id}:delete`);
    try {
      await read(await fetch(assetUrl(asset), { method: "DELETE" }));
      setAssets(current => current.filter(item => item.id !== asset.id));
    } catch (reason) { notify(message(reason, "No se pudo borrar el archivo.")); }
    finally { setBusy(""); }
  }

  return <>
    <div className="page-heading">
      <div><div className="eyebrow"><span className="eyebrow-line" /> ARCHIVOS DE TUS MARCAS</div><h1>Biblioteca</h1><p>Las fotos, logos y documentos con los que trabajan tus agentes.</p></div>
      <button className="primary-button" aria-label="Subir archivos" disabled={!ready || !brands.length} onClick={() => openUpload()}><Upload size={17} /> Subir archivos</button>
    </div>

    {uploadOpen && <section className={styles.upload} aria-label="Subir archivos">
      <div className={styles.uploadHead}><h2>Subir archivos</h2><button className="icon-button" aria-label="Cerrar" disabled={Boolean(progress)} onClick={() => setUploadOpen(false)}><X size={17} /></button></div>
      <div className={styles.uploadFields}>
        <label><span className="field-label">Marca</span><select className="field-control" value={uploadBrandId} disabled={Boolean(progress)} onChange={event => { setUploadBrandId(event.target.value); setProject(defaultProject(brandById.get(event.target.value))); }}>
          <option value="">Elige una marca</option>{brands.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {uploadBrand && needsProject(uploadBrand) && <label><span className="field-label">Proyecto</span><select className="field-control" value={project} disabled={Boolean(progress)} onChange={event => setProject(event.target.value)}>
          <option value="">Sin proyecto (solo logos)</option>{uploadBrand.websiteUrls.map(url => <option key={url} value={url}>{projectLabel(url)}</option>)}
        </select></label>}
        <input ref={fileInput} type="file" multiple hidden accept={ASSET_ACCEPT} onChange={event => void upload(Array.from(event.target.files ?? []))} />
        <button className="primary-button" disabled={!uploadBrand || Boolean(progress)} onClick={() => fileInput.current?.click()}>{progress ? "Subiendo…" : "Elegir archivos"}</button>
      </div>
      {uploadBrand && needsProject(uploadBrand) && !project && <p className={styles.warn}><CircleAlert size={14} /> {uploadBrand.name} tiene webs registradas: sin proyecto, el agente solo toma los logos e ignora las fotos y los documentos.</p>}
      <p className={styles.hint}>JPG, PNG, WebP, PDF, TXT o MD, hasta 15 MB cada uno. El agente toma cada foto como una foto real de la marca y crea la pieza a partir de ella: sube fotos propias o con permiso de uso. Los logos se reconocen si el nombre del archivo contiene “logo”.</p>
      {progress && <p className={styles.progress} role="status">{progress}</p>}
      {uploadErrors.length > 0 && <ul className={styles.errors} role="alert">{uploadErrors.map(item => <li key={item}>{item}</li>)}</ul>}
    </section>}

    {error && !loading ? <div className="empty-state empty-error"><p>{error}</p><button onClick={() => { setLoading(true); setAttempt(value => value + 1); }}>Intentar de nuevo</button></div>
      : loading || !ready ? <div className="empty-state"><span className="loader-dot" />Cargando la biblioteca…</div>
        : <>
          <div className={styles.brands} aria-label="Filtrar por marca">
            <button className={!brandId ? styles.on : ""} aria-pressed={!brandId} onClick={() => selectBrand("")}>Todas <b>{assets.length}</b></button>
            {brands.map(item => <button key={item.id} className={brandId === item.id ? styles.on : ""} aria-pressed={brandId === item.id} onClick={() => selectBrand(item.id)}>
              <i style={{ background: item.color }} />{item.name} <b>{assets.filter(asset => asset.brandId === item.id).length}</b>
            </button>)}
          </div>

          {!brandId && assets.length > 0 && withoutPhotos.length > 0 && <p className={styles.notice}><Images size={15} /><span>Sin fotos en la biblioteca: {withoutPhotos.map((item, index) => <span key={item.id}>{index > 0 && ", "}<button onClick={() => selectBrand(item.id)}>{item.name}</button></span>)}.</span></p>}
          {ignored.length > 0 && <p className={`${styles.notice} ${styles.noticeWarn}`}><CircleAlert size={15} /><span>{ignored.length === 1 ? "Hay 1 archivo que no llega al agente" : `Hay ${ignored.length} archivos que no llegan al agente`} porque falta elegir su proyecto. <button aria-pressed={showIgnored} onClick={() => { setOnlyIgnored(!showIgnored); setVisible(PAGE); }}>{showIgnored ? "Ver todos" : ignored.length === 1 ? "Verlo" : "Verlos"}</button></span></p>}

          {inBrand.length > 0 && <div className={styles.tools}>
            <div className={styles.kinds} aria-label="Filtrar por tipo">{KINDS.map(item => <button key={item.value} className={kind === item.value ? styles.on : ""} aria-pressed={kind === item.value} onClick={() => { setKind(item.value); setVisible(PAGE); }}>{item.label} <b>{item.value ? inBrand.filter(asset => assetKind(asset) === item.value).length : inBrand.length}</b></button>)}</div>
            <label className={styles.search}><Search size={14} /><input type="search" value={query} placeholder="Buscar por nombre" aria-label="Buscar por nombre" onChange={event => { setQuery(event.target.value); setVisible(PAGE); }} /></label>
          </div>}

          {matching.length > 0 ? <ul className={styles.grid}>{matching.slice(0, visible).map(asset => {
            const owner = brandById.get(asset.brandId);
            const type = assetKind(asset);
            const missing = isIgnored(asset);
            const working = busy.startsWith(asset.id);
            return <li key={asset.id} className={styles.card}>
              <Thumb asset={asset} />
              <button className={styles.delete} aria-label={`Borrar ${asset.name}`} title="Borrar" disabled={Boolean(busy)} onClick={() => void remove(asset)}><Trash2 size={14} /></button>
              <div className={styles.body}>
                <strong title={asset.name}>{asset.name}</strong>
                <span className={styles.meta}><i style={{ background: owner?.color }} />{asset.brand} · {weight(asset.size)}</span>
                {type === "photo" && asset.uses !== null && !missing && <span className={styles.usage} title={asset.lastUsed ? `Última vez: ${format(new Date(asset.lastUsed), "d 'de' MMMM", { locale: es })}` : undefined}>{asset.uses ? `El agente la usó ${plural(asset.uses, "vez", "veces")}` : "El agente aún no la usa"}</span>}
                {owner && needsProject(owner) && !isLogoName(asset.name) && <label className={`${styles.project} ${missing ? styles.projectMissing : ""}`}>
                  <span>{missing ? "Elige su proyecto" : "Proyecto"}</span>
                  <select value={missing ? "" : asset.sourceUrl} disabled={Boolean(busy)} aria-label={`Proyecto de ${asset.name}`} onChange={event => void assignProject(asset, event.target.value)}>
                    <option value="">Sin proyecto</option>{owner.websiteUrls.map(url => <option key={url} value={url}>{projectLabel(url)}</option>)}
                  </select>
                </label>}
                {type !== "document" && <div className={styles.actions} role="group" aria-label={`Usar ${asset.name} en`}>
                  <span>Usar en</span>
                  <button disabled={Boolean(busy)} onClick={() => void putInPost(asset, "Imagen")}>{busy === `${asset.id}:Imagen` ? "Preparando…" : "Publicación"}</button>
                  <button disabled={Boolean(busy)} onClick={() => void putInPost(asset, "Historia")}>{busy === `${asset.id}:Historia` ? "Preparando…" : "Historia"}</button>
                </div>}
                {working && <span className={styles.srOnly} role="status">Trabajando en {asset.name}</span>}
              </div>
            </li>;
          })}</ul> : <div className={`empty-state ${styles.empty}`}><div className="empty-icon"><Images size={20} /></div>
            {inBrand.length > 0 ? <><strong>Nada coincide con el filtro</strong><button className="empty-cta" onClick={() => { setKind(""); setQuery(""); setOnlyIgnored(false); }}>Quitar filtros</button></>
              : <><strong>{selected ? `${selected.name} no tiene archivos en la biblioteca` : "La biblioteca está vacía"}</strong>
                <span>{!selected ? "Sube las fotos, logos y documentos de tus marcas."
                  : selected.websiteUrls.length || selected.driveConnected ? `El agente trabaja con las fotos de su ${[selected.websiteUrls.length ? "web" : "", selected.driveConnected ? "carpeta de Drive" : ""].filter(Boolean).join(" y su ")}. Sube aquí las que quieras sumar.`
                    : "Sin fotos aquí, en una web ni en Drive, el agente no puede crear sus piezas."}</span>
                <button className="empty-cta" disabled={!brands.length} onClick={() => openUpload()}><Upload size={14} /> Subir archivos</button></>}
          </div>}
          {matching.length > visible && <button className={`secondary-button ${styles.more}`} onClick={() => setVisible(value => value + PAGE)}>Mostrar más ({matching.length - visible})</button>}
          {assets.length > 0 && <p className={styles.foot}>Las fotos que el agente toma de la web, Google Drive o Instagram no se guardan aquí.</p>}
        </>}
  </>;
}
