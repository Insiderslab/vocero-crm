"use client";
import { useCallback, useEffect, useState } from "react";

type View = {stage:string;termsVersion:string;name:string;referral?:string;kitUrl?:string;whatsappUrl?:string;kit?:{title:string;copy:string}};
export function AlianzaPublica({token}:{token:string}) {
 const [view,setView]=useState<View|null>(null);
 const [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 const [consent,setConsent]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const request=useCallback(async (action:"view"|"accept"|"decline",termsVersion?:string) => {
  setBusy(true);setError("");setLoaded(true);
  try {
   const res=await fetch("/api/marine?alianza=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,token,...(action==="accept"?{termsVersion}:{})}),cache:"no-store"});
   const data=await res.json();
   if(!res.ok) throw Error(res.status===404?"Este enlace ya no está disponible. Solicita uno nuevo a La Bambola.":data.error?.message||"No se pudo completar la solicitud.");
   setView(data as View);
  } catch(e){setError(e instanceof Error?e.message:"Error de conexión.");}
  finally{setBusy(false);}
 },[token]);
 useEffect(()=>{void request("view");},[request]);
 return <main className="mx-auto max-w-lg p-4 sm:p-8 space-y-5">
  <header className="space-y-2"><p className="text-sm text-muted-foreground">La Bambola · Morrocoy</p><h1 className="text-2xl font-semibold">Alianza comercial</h1></header>
  {error&&<p role="alert" className="text-sm text-red-500">{error}</p>}
  {!loaded&&<button className="rounded-lg border px-4 py-3" disabled={busy} onClick={()=>void request("view")}>Consultar invitación</button>}
  {loaded&&!view&&error&&<button className="rounded-lg border px-4 py-3" disabled={busy} onClick={()=>void request("view")}>Reintentar</button>}
  {view&&<section className="space-y-4 rounded-xl border p-4">
   <h2 className="text-lg font-semibold">{view.name}</h2>
   {view.stage==="contacted"&&<>
    <p>La Bambola propone explorar una colaboración para ofrecer experiencias en catamarán en Morrocoy.</p>
    <p>La referencia comercial es una comisión del 10 % del importe cobrado del tour, descontados los reembolsos y sin incluir extras. Cada reserva y sus condiciones requieren confirmación.</p>
    <p className="text-sm text-muted-foreground">Aceptar expresa interés en continuar. Dirección revisará la solicitud antes de habilitar el kit. Este paso no firma un contrato ni genera pagos.</p>
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> He leído las condiciones y deseo continuar.</label>
    <div className="flex flex-wrap gap-2"><button className="rounded-lg border px-4 py-3" disabled={!consent||busy} onClick={()=>void request("accept",view.termsVersion)}>Aceptar propuesta</button><button className="rounded-lg border px-4 py-3" disabled={busy} onClick={()=>{if(window.confirm("¿Quieres declinar esta propuesta? Esta decisión es definitiva."))void request("decline");}}>Declinar</button></div>
   </>}
   {view.stage==="accepted"&&<><p>Tu interés quedó registrado. La dirección revisará la propuesta.</p><button className="rounded-lg border px-4 py-3" disabled={busy} onClick={()=>void request("view")}>Actualizar estado</button></>}
   {view.stage==="declined"&&<p>Gracias por responder. Tu decisión quedó registrada.</p>}
   {view.stage==="approved"&&<><p>Alianza aprobada.</p>{view.referral&&<p>Referencia comercial · <strong>{view.referral}</strong></p>}
    {view.whatsappUrl&&<div className="space-y-2"><p className="text-sm">Si deseas recibir el kit por WhatsApp, abre el chat y envía la solicitud preparada. Abrir el chat no envía ningún mensaje.</p><a className="inline-block rounded-lg border px-4 py-3" href={view.whatsappUrl} target="_blank" rel="noopener noreferrer">Solicitar kit por WhatsApp</a></div>}
    {view.kit&&<div className="space-y-2"><h3 className="font-semibold">{view.kit.title}</h3><p>{view.kit.copy}</p>
     {view.kitUrl&&<a className="underline break-all" href={view.kitUrl} target="_blank" rel="noopener noreferrer">Abrir carpeta del kit</a>}
     <button className="block rounded-lg border px-4 py-2" onClick={()=>void navigator.clipboard.writeText(view.kit!.copy).catch(()=>setError("No se pudo copiar. Selecciona el texto."))}>Copiar presentación</button>
    </div>}</>}
  </section>}
 </main>;
}

