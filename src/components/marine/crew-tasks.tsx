"use client";

import { useState } from "react";
import { resolveMarineAssignment } from "@/lib/marine/assignment";
import { isServiceActive, SERVICE_LABELS } from "@/lib/marine/guardia";
import type { MarineTeamMember, MarineTripView } from "@/lib/marine/types";

type Scope = "Todas" | "Mis tareas" | "Sin asignar";
type Source = {trip: MarineTripView; team: MarineTeamMember[]; currentMemberId?: string | null};
const units = {paella: "porciones", float: "colchonetas", attention: "personas para atender"};
const outline = "min-h-12 rounded-xl border border-slate-300 px-3 py-2 font-semibold disabled:opacity-50";

export function prepareTasks({trip, team, currentMemberId}: Source, scope: Scope = "Todas") {
  const held: typeof trip.services = [];
  const rows = trip.services.filter(s => {
    if (s.status !== "cancelled" && isServiceActive(trip, s.bookingId)) return true;
    held.push(s);
    return false;
  }).map(s => {
    const assignment = resolveMarineAssignment(s, team);
    return {s, assignment, mine: assignment.verified && !!currentMemberId && s.assignedMemberId === currentMemberId};
  });
  const selected = rows.filter(r => scope === "Todas" || (scope === "Mis tareas" ? r.mine : !r.assignment.verified));
  const open = selected.filter(r => r.s.status !== "done");
  const totals = {paella: 0, float: 0, attention: 0};
  for (const {s} of open) {
    if (s.serviceKind && Object.hasOwn(totals, s.serviceKind)) totals[s.serviceKind] += s.quantity;
  }
  return {
    totals, open, done: selected.filter(r => r.s.status === "done"),
    held,
    mine: rows.filter(r => r.mine && r.s.status !== "done").length,
    missing: rows.filter(r => !r.assignment.verified && r.s.status !== "done").length,
  };
}

export function TaskShortcut(props: Source & {disabled:boolean; onOpen:()=>void}) {
  const { open, mine, missing } = prepareTasks(props);
  return <button type="button" className="flex min-h-14 w-full items-center justify-between gap-2 rounded-xl bg-teal-50 p-3 text-left text-teal-950" disabled={props.disabled} onClick={props.onOpen}>
    <span><strong className="block">Preparar el tour · {open.length} por hacer</strong>
    <span className="text-sm">{mine} para mí · {missing} sin asignar</span></span><span aria-hidden="true">→</span>
  </button>;
}

function MyFiles({tripId, disabled}: {tripId: string; disabled:boolean}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function getFile(brief: "ics" | "email") {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/marine?" + new URLSearchParams({tripId, brief}), {cache:"no-store"});
      const mime = brief === "ics" ? "text/calendar" : "message/rfc822";
      if (!response.ok || !response.headers.get("content-type")?.startsWith(mime)) {
        setMessage("No se pudo descargar. Actualiza el tour y comprueba tus tareas.");
        return;
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = brief === "ics" ? "mi-turno.ics" : "mi-turno.eml";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setMessage(brief === "ics" ? "Abre el archivo .ics en tu calendario." : "Abre el borrador .eml en tu aplicación de correo.");
    } catch { setMessage("Comprueba la conexión e intenta de nuevo."); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 space-y-2 border-t pt-3">
    <strong>Descargar mis tareas pendientes</strong>
    <div className="grid gap-2 sm:grid-cols-2">
      <button className={outline} disabled={disabled || busy} onClick={() => void getFile("ics")}>Calendario (.ics)</button>
      <button className={outline} disabled={disabled || busy} onClick={() => void getFile("email")}>Borrador de correo</button>
    </div>
    <p className="text-sm text-slate-600">Copia del momento. Consulta los cambios aquí. No se envía ningún correo.</p>
    <p role="status" className="text-sm">{message}</p>
  </div>;
}

export function CrewTasks(props: Source & {disabled:boolean; advance:(id:string,status:"doing"|"done")=>void}) {
  const [scope,setScope] = useState<Scope>("Todas");
  const {trip, disabled, advance} = props;
  const {open,done,totals,mine,held} = prepareTasks(props,scope);
  if (trip.status === "completed" || trip.status === "cancelled") {
    return <><h2 className="text-lg font-bold">Servicios y tareas</h2><p>Tour cerrado. No hay tareas activas.</p>
      {trip.services.filter(s=>s.status !== "cancelled").map(s=><p key={s.id}>{s.label} × {s.quantity} · {s.status==="done"?"Listo":"Sin completar"}</p>)}</>;
  }
  return <>
    <h2 className="text-lg font-bold">Servicios y tareas</h2>
    <div className="my-3 flex flex-wrap gap-1">
      {(["Todas","Mis tareas","Sin asignar"] as const).map(item =>
        <button key={item} aria-pressed={scope===item} className={outline+" text-sm aria-pressed:border-teal-800 aria-pressed:bg-teal-800 aria-pressed:text-white"} onClick={()=>setScope(item)}>{item}</button>)}
    </div>
    {scope==="Todas" && held.length>0 && <details className="mb-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
      <summary className="cursor-pointer font-semibold">No preparar · {held.length} fuera del recuento</summary>
      {held.map(s=>{
        const booking=trip.bookings.find(b=>b.id===s.bookingId);
        const reason=s.status==="cancelled" || booking?.status==="cancelled" ? "Cancelado" : "Reserva sin confirmar";
        return <p key={s.id} className="break-words pt-2">{s.label} × {s.quantity} · {booking?.reference && booking.reference+" · "}{reason}</p>;
      })}
    </details>}
    <div aria-live="polite">
      <p className="font-semibold">{open.length ? "Por preparar · " + open.length + " tareas" : "Sin tareas pendientes en esta vista"}</p>
      <ul className="my-2 flex flex-wrap gap-2">
        {(Object.keys(totals) as (keyof typeof totals)[]).filter(k=>totals[k]>0).map(k=>
          <li key={k} className="rounded-lg bg-teal-50 p-2 text-teal-950"><b>{totals[k]}</b> {k==="paella" ? "porciones de paella" : units[k]}</li>)}
      </ul>
    </div>
    {open.map(({s,assignment,mine:myTask})=><div key={s.id} className="flex items-center justify-between gap-2 border-t py-3">
      <div className="min-w-0 break-words"><p className="font-semibold">{s.serviceKind ? SERVICE_LABELS[s.serviceKind] : s.label} × {s.quantity}</p>
        <p className="text-sm text-slate-600">{myTask ? "Para mí" : assignment.label} · {s.status==="doing"?"En curso":"Pendiente"}</p>
        {s.bookingId && <p className="text-sm">Reserva {trip.bookings.find(b=>b.id===s.bookingId)?.reference}</p>}
      </div>
      <button className="min-h-12 rounded-xl bg-sky-800 px-3 font-semibold text-white disabled:opacity-50" disabled={disabled} onClick={()=>advance(s.id,s.status==="pending"?"doing":"done")}>{s.status==="pending"?"Empezar":"Listo"}</button>
    </div>)}
    {done.length>0 && <details className="border-t py-3"><summary className="cursor-pointer font-semibold">Listas · {done.length}</summary>
      {done.map(({s,assignment})=><p key={s.id} className="break-words py-1 text-sm">{s.label} × {s.quantity} · {assignment.label}</p>)}</details>}
    {mine>0 && <MyFiles key={trip.id} tripId={trip.id} disabled={disabled}/>}
  </>;
}
