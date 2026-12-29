"use client";

import { useCallback, useEffect, useState } from "react";

type Row = {
  id: string; name: string; host: string; url: string; source: string;
  stage: "new" | "contacted" | "accepted" | "approved" | "excluded";
  morrocoy: boolean; b2b: boolean; fullDay: boolean; reason: string;
  next: string; kitUrl: string; score: number; nextAction: string; draft: string;
};
type View = { organizationId: string; version: number; rows: Row[]; warnings?: string[] };
const box = "rounded-xl border border-border p-4 space-y-3";
const field = "rounded-lg border border-border bg-background px-3 py-2 text-sm min-w-0 max-w-full";
const button = "rounded-lg border border-border px-3 py-2 text-sm font-medium disabled:opacity-50";
const labels: Record<Row["stage"], string> = { new: "Por contactar", contacted: "En seguimiento", accepted: "Aceptada", approved: "Aprobada", excluded: "Excluida" };

export function AlianzasPanel({ organizationId }: { organizationId: string }) {
  return <Session key={organizationId} organizationId={organizationId} />;
}
function Session({ organizationId }: { organizationId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [urls, setUrls] = useState("");
  const [filter, setFilter] = useState("active");
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    const res = await fetch("/api/marine?agencias=1", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw Error(data.error?.message || "No se pudieron cargar las alianzas.");
    if (data.organizationId !== organizationId) throw Error("La organización cambió. Actualiza la página.");
    setView(data as View);
  }, [organizationId]);
  useEffect(() => { void load().catch(e => setError(String(e.message))); }, [load]);
  async function submit(action: string, values: Record<string, unknown> = {}) {
    if (!view || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/marine?agencias=1", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, organizationId, version: view.version, ...values }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409) await load();
        throw Error(data.error?.message || "No se pudo guardar.");
      }
      if (data.organizationId !== organizationId) throw Error("La organización cambió. Actualiza la página.");
      setView(data as View);
      if (action === "import") setUrls("");
      setNotice(data.warnings?.length ? data.warnings.join(" · ") : "Cambios guardados.");
    } catch (e) { setError(e instanceof Error ? e.message : "Error de conexión."); }
    finally { setBusy(false); }
  }
  const rows = view?.rows.filter(r => filter === "all" || (filter === "active" ? r.stage !== "excluded" : r.stage === filter)) ?? [];
  return <section className={box}>
    <header className="space-y-1">
      <p className="text-xs uppercase tracking-widest text-muted-foreground">Dirección · Desarrollo comercial</p>
      <h2 className="text-xl font-semibold">Alianzas con agencias</h2>
      <p className="text-sm text-muted-foreground">Organiza candidatos, seguimiento y preparación del kit. Las acciones se registran manualmente y no envían mensajes ni conceden acceso.</p>
    </header>
    {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {!view ? <button className={button} onClick={() => { setError(""); void load().catch(e => setError(String(e.message))); }}>Cargar alianzas</button> : <>
      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className={button} onClick={() => void submit("scan")}>Buscar en CRM y reservas</button>
        <button disabled={busy} className={button} onClick={() => { setError(""); void load().catch(e => setError(String(e.message))); }}>Actualizar</button>
      </div>
      <details className={box}>
        <summary className="cursor-pointer font-medium">Importar enlaces públicos</summary>
        <label className="block text-sm">Una URL HTTPS por línea
          <textarea className={field + " block w-full mt-2"} rows={3} value={urls} onChange={e => setUrls(e.target.value)} />
        </label>
        <p className="text-xs text-muted-foreground">Se valida el dominio localmente. No se visita ni se extrae contenido del sitio.</p>
        <button disabled={busy || !urls.trim()} className={button} onClick={() => void submit("import", { urls })}>Importar</button>
      </details>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{rows.length} candidatos · Prioridad por afinidad</p>
        <select aria-label="Filtrar candidatos" className={field} value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="active">Activos</option><option value="all">Todos</option>
          {Object.entries(labels).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {!rows.length && <p className="text-sm text-muted-foreground">No hay candidatos en esta vista. Busca en el CRM o importa enlaces.</p>}
      {rows.map(r => <Candidate key={r.id + ":" + view.version} row={r} busy={busy} submit={submit} />)}
      <p className="text-xs text-muted-foreground">Comisión acordada para estimación · 10 % del tour cobrado menos reembolsos, sin extras. Los pagos requieren gestión independiente.</p>
    </>}
  </section>;
}
function Candidate({ row: r, busy, submit }: { row: Row; busy: boolean; submit: (a: string, v?: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = useState(r.name);
  const [reason, setReason] = useState(r.reason);
  const [flags, setFlags] = useState([r.morrocoy, r.b2b, r.fullDay]);
  const [date, setDate] = useState(r.next);
  const [url, setUrl] = useState(r.kitUrl);
  const [confirmed, setConfirmed] = useState(false);
  const send = (action: string, values: Record<string, unknown> = {}) => void submit(action, { id: r.id, ...values });
  return <details className={box}>
    <summary className="cursor-pointer">
      <span className="font-semibold">{r.name}</span>
      <span className="ml-2 text-xs text-muted-foreground">{labels[r.stage]} · {r.source} · {r.score}/7</span>
      <span className="block text-sm mt-1">Próximo paso · {r.nextAction}{r.next ? ` · ${r.next}` : ""}</span>
    </summary>
    {r.url && <a className="block break-all text-sm underline" href={r.url} target="_blank" rel="noopener noreferrer">{r.host}</a>}
    {r.stage !== "excluded" && <>
      {r.stage === "new" && <div className="space-y-2">
        <label className="block text-sm">Nombre comercial<input className={field + " block w-full"} value={name} onChange={e => setName(e.target.value)} /></label>
        <div className="flex flex-wrap gap-3">{["Morrocoy", "B2B", "Full day"].map((label,i) => <label key={label} className="text-sm"><input type="checkbox" checked={flags[i]} onChange={e => setFlags(old => old.map((v,j) => i === j ? e.target.checked : v))} /> {label}</label>)}</div>
        <label className="block text-sm">Motivo de calificación<input className={field + " block w-full"} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <button disabled={busy || !name.trim() || !reason.trim()} className={button} onClick={() => send("qualify", { name, reason, morrocoy: flags[0], b2b: flags[1], fullDay: flags[2] })}>Guardar calificación</button>
      </div>}
      {r.draft && <div className="rounded-lg bg-muted p-3 text-sm space-y-2"><p className="font-medium">Borrador para revisar</p><p>{r.draft}</p>
        <button className={button} onClick={() => { void navigator.clipboard.writeText(r.draft).then(() => setConfirmed(true)).catch(() => setConfirmed(false)); }}>{confirmed ? "Copiado" : "Copiar borrador"}</button>
      </div>}
      {((r.stage === "new" && !!r.reason) || r.stage === "contacted") && <div className="space-y-2">
        <label className="block text-sm">Próximo seguimiento<input type="date" className={field + " block"} value={date} onChange={e => setDate(e.target.value)} /></label>
        <button disabled={busy || !date} className={button} onClick={() => send(r.stage === "new" ? "contact" : "followup", { next: date })}>{r.stage === "new" ? "Registrar contacto realizado" : "Registrar seguimiento"}</button>
      </div>}
      {r.stage === "contacted" && <button disabled={busy} className={button} onClick={() => send("accept")}>Registrar aceptación confirmada</button>}
      {r.stage === "accepted" && <button disabled={busy} className={button} onClick={() => send("approve")}>Aprobar alianza</button>}
      {r.stage === "approved" && <div className="space-y-2">
        <label className="block text-sm">Carpeta pública de Drive<input className={field + " block w-full"} type="url" value={url} onChange={e => setUrl(e.target.value)} /></label>
        <button disabled={busy || !url.trim()} className={button} onClick={() => send("kit", { url, confirmed: true })}>Confirmar enlace público y preparar borrador</button>
      </div>}
      <button disabled={busy} className={button + " text-red-500"} onClick={() => { if (window.confirm("La exclusión es permanente. ¿Continuar?")) send("exclude"); }}>Excluir permanentemente</button>
    </>}
  </details>;
}
