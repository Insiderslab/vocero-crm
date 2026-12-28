"use client";

import { useState } from "react";
import { formatMinor, ingestAgencies, parseMinor, prospectDraft, simulateGate, tourCommission, type Prospect } from "@/lib/marine/agencies";

export function AgencyLab({ organizationId }: { organizationId: string }) {
  return <AgencyLabSession key={organizationId} organizationId={organizationId} />;
}

function AgencyLabSession({ organizationId }: { organizationId: string }) {
  const [input, setInput] = useState("");
  const [rows, setRows] = useState<Prospect[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [filter, setFilter] = useState("all");
  const [approved, setApproved] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [current, setCurrent] = useState(false);
  const [same, setSame] = useState(false);
  const [valid, setValid] = useState(false);
  const [amounts, setAmounts] = useState(["", "", ""]);
  const [currency, setCurrency] = useState("");
  const [status, setStatus] = useState("");
  const update = (index: number, patch: Partial<Prospect>) => setRows(old => old.map((r, i) => i === index ? { ...r, ...patch } : r));
  const ingest = () => {
    const result = ingestAgencies(input, organizationId, rows);
    setRows(result.rows); setErrors(result.errors); setInput("");
  };
  const materials = simulateGate({ organization: organizationId, agency: "demo", recordOrganization: same ? organizationId : "", recordAgency: "demo", approved, accepted, revoked, version: "v1", currentVersion: current ? "v1" : "v2", from: 0, until: valid ? 2 : 1, now: 1 });
  const values = amounts.map(parseMinor);
  const commission = tourCommission(values[0] ?? null, values[1] ?? null, values[2] ?? null, currency, status);
  const box = "min-w-0 rounded border border-border p-3 space-y-3";
  const field = "min-w-0 max-w-full rounded border border-border bg-transparent px-2 py-1";
  return <details className={box}>
    <summary className="cursor-pointer font-semibold">Laboratorio de agencias · Dirección</summary>
    <p className="text-sm">Prueba local y temporal. No envía mensajes, concede acceso ni guarda datos. Use solo fuentes comerciales públicas o datos ficticios.</p>
    <section className={box}>
      <h3 className="font-semibold">Candidatos</h3>
      <p className="text-sm">Las palabras de la URL son sugerencias. Verifique la fuente y marque solo lo que corresponda.</p>
      <label className="block text-sm">Una URL HTTPS pública por línea
        <textarea className={`${field} block w-full`} rows={3} value={input} onChange={e => setInput(e.target.value)} />
      </label>
      <button type="button" className={field} onClick={ingest}>Incorporar lote</button>
      {errors.map((error, i) => <p role="status" key={i} className="text-sm">{error}</p>)}
      <label>Filtrar por <select className={field} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Todos</option><option value="morrocoy">Morrocoy</option><option value="b2b">B2B</option><option value="fullDay">Full day</option><option value="excluded">Excluidos</option>
      </select></label>
      {rows.map((r, i) => (filter === "all" || (filter === "morrocoy" ? r.morrocoy : filter === "b2b" ? r.b2b : filter === "fullDay" ? r.fullDay : r.excluded)) &&
        <details key={r.host} className={box}>
          <summary className="cursor-pointer">{r.name} {r.excluded ? "· Excluido" : ""}</summary>
          <p className="break-all text-sm">{r.url}</p>
          {!!r.hints.length && <p className="text-sm">Sugerencias de URL · {r.hints.join(", ")}</p>}
          <label className="block">Nombre <input className={field} value={r.name} onChange={e => update(i, { name: e.target.value })} /></label>
          <div className="flex flex-wrap gap-3">
            {(["morrocoy", "b2b", "fullDay", "excluded"] as const).map((k, n) => <label key={k}><input type="checkbox" checked={r[k]} onChange={e => update(i, { [k]: e.target.checked })} /> {["Morrocoy", "B2B", "Full day", "Excluir"][n]}</label>)}
          </div>
          <label className="block">Motivo de calificación <input className={field} value={r.reason} onChange={e => update(i, { reason: e.target.value })} /></label>
          <p className="text-sm">Calificación · {r.excluded ? "Excluido" : !r.reason.trim() ? "Pendiente de motivación" : r.morrocoy && (r.b2b || r.fullDay) ? "Afinidad indicada para revisión" : "Afinidad por revisar"}</p>
          <label className="block">Objeción o duda <input className={field} value={r.objection} onChange={e => update(i, { objection: e.target.value })} /></label>
          {!r.excluded && <><p className="text-sm font-semibold">Borrador para revisar</p><p className="text-sm">{prospectDraft(r)}</p></>}
        </details>)}
      <button type="button" className={field} onClick={() => { setRows([]); setErrors([]); setInput(""); }}>Limpiar lote</button>
    </section>
    <details className={box}>
      <summary className="cursor-pointer">Simulador de acceso · Solo prueba</summary>
      {([
        [approved, setApproved, "Aprobación explícita"], [accepted, setAccepted, "Adhesión confirmada"],
        [same, setSame, "Misma organización y agencia"], [current, setCurrent, "Versión vigente"],
        [valid, setValid, "Dentro del plazo"], [revoked, setRevoked, "Revocado"]
      ] as const).map(([v, set, label]) => <label key={label} className="block"><input type="checkbox" checked={v} onChange={e => set(e.target.checked)} /> {label}</label>)}
      <p role="status">{materials.length ? `Tipos propuestos: ${materials.join(", ")}` : "Bloqueado en la simulación."}</p>
      <p className="text-sm">Las condiciones y los derechos de medios reales siguen sin verificar.</p>
    </details>
    <details className={box}>
      <summary className="cursor-pointer">Comisión por reserva · 10 %</summary>
      <p className="text-sm">Ingrese importes de una sola moneda y reserva, por ejemplo 100,00 o 20.00. Los extras quedan fuera de la base.</p>
      {["Tour cobrado", "Tour reembolsado", "Extras cobrados"].map((label, i) => <label key={label} className="block">{label} <input className={field} inputMode="decimal" value={amounts[i]} onChange={e => setAmounts(old => old.map((v, j) => i === j ? e.target.value : v))} /></label>)}
      <select aria-label="Moneda" className={field} value={currency} onChange={e => setCurrency(e.target.value)}><option value="">Moneda</option><option>USD</option><option>VES</option></select>{" "}
      <select aria-label="Estado" className={field} value={status} onChange={e => setStatus(e.target.value)}><option value="">Estado</option><option value="confirmed">Confirmada</option><option value="cancelled">Cancelada</option></select>
      <p role="status">{commission === null ? "Sin estimación. Revise los datos." : `Comisión simulada: ${formatMinor(commission, currency)}.`}</p>
    </details>
  </details>;
}
