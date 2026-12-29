"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Item={label:string;quantity:number;status:string};
type Data={
 identity:{organizationId:string;memberId:string};
 rows:{startAt:string;endAt:string;items:Item[]}[];
 calendar:{enabled:boolean;active:boolean;expires:number|null};
 push:{available:boolean;enabled:boolean;publicKey:string|null};
};
const button="min-h-11 rounded-xl border border-slate-300 px-3 py-2 font-semibold disabled:opacity-50";
const date=(v:string|number)=>new Intl.DateTimeFormat("es-VE",{timeZone:"America/Caracas",dateStyle:"medium",timeStyle:"short"}).format(new Date(v));
const endpoint="/api/marine?turnos=1";
async function request(action?:string,extra:Record<string,unknown>={}) {
 const res=await fetch(endpoint,action?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...extra}),cache:"no-store"}:{cache:"no-store"});
 if(!res.ok) throw new Error("No se pudo completar la solicitud.");
 return res.json();
}
async function activeRegistration():Promise<ServiceWorkerRegistration>{
 const reg=await navigator.serviceWorker.register("/api/marine?worker=1",{scope:"/api/marine"});
 if(reg.active) return reg;
 const worker=reg.installing??reg.waiting;
 if(!worker) throw new Error("El navegador no pudo activar las notificaciones.");
 await new Promise<void>((resolve,reject)=>{
  const timer=setTimeout(()=>{worker.removeEventListener("statechange",check);reject(new Error("No se pudo activar el servicio."));},10000);
  function check(){
   if(worker!.state==="activated"||worker!.state==="redundant"){
    clearTimeout(timer);worker!.removeEventListener("statechange",check);
    if(worker!.state==="activated") resolve(); else reject(new Error("No se pudo activar el servicio."));
   }
  }
  worker.addEventListener("statechange",check);check();
 });
 return reg;
}
function Panel({organizationId,memberId}:{organizationId:string;memberId:string}){
 const [data,setData]=useState<Data|null>(null),[credentials,setCredentials]=useState<{url:string;username:string;password:string}|null>(null),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const mounted=useRef(false);
 const previous=useRef<string|null>(null);
 const refresh=useCallback(async()=>{const result=await request() as Data;if(result.identity.organizationId!==organizationId||result.identity.memberId!==memberId){if(mounted.current){setData(null);setCredentials(null);setMessage("La cuenta cambió. Actualiza la página.");}return;}
  if(mounted.current){
   const snapshot=JSON.stringify(result.rows);
   if(previous.current!==null&&previous.current!==snapshot)setMessage(result.rows.length?"Tus tareas cambiaron.":"Ya no tienes tareas asignadas.");
   previous.current=snapshot;setData(result);
  }},[organizationId,memberId]);
 useEffect(()=>{
  mounted.current=true;
  const update=()=>{void refresh().catch(()=>{if(mounted.current)setMessage("No se pudieron cargar las tareas.");});};
  update();const timer=setInterval(update,60000);
  window.addEventListener("focus",update);
  return ()=>{mounted.current=false;clearInterval(timer);window.removeEventListener("focus",update);};
 },[refresh]);
 async function run(fn:()=>Promise<void>){
  setBusy(true);setMessage("");
  try{await fn();if(mounted.current)await refresh();}
  catch{if(mounted.current)setMessage("No se pudo completar la solicitud. Comprueba los permisos y vuelve a intentar.");}
  finally{if(mounted.current)setBusy(false);}
 }
 function calendar(){
  void run(async()=>{
   const r=await request("calendar.create",{organizationId,memberId}) as {url:string;username:string;password:string};
   if(mounted.current){setCredentials(r);setMessage("Credenciales creadas. Guárdalas de forma privada; solo se muestran ahora.");}
  });
 }
 function revoke(){
  void run(async()=>{await request("calendar.revoke",{organizationId,memberId});if(mounted.current){setCredentials(null);setMessage("Acceso revocado.");}});
 }
 function enablePush(){
  void run(async()=>{
   if(!("Notification" in window)||!("serviceWorker" in navigator)||!("PushManager" in window)||!window.isSecureContext||!data?.push.publicKey) throw new Error();
   const permission=await Notification.requestPermission();
   if(permission!=="granted") throw new Error();
   const reg=await activeRegistration();
   const key=data.push.publicKey.replace(/-/g,"+").replace(/_/g,"/");
   const bytes=Uint8Array.from(atob(key),c=>c.charCodeAt(0));
   const sub=await reg.pushManager.getSubscription()??await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
   await request("push.subscribe",{organizationId,memberId,endpoint:sub.endpoint,consent:true});
   if(mounted.current)setMessage("Notificaciones activadas para este dispositivo.");
  });
 }
 function disablePush(){
  void run(async()=>{
   let sub:PushSubscription|null=null;
   try {
    const reg="serviceWorker" in navigator?await navigator.serviceWorker.getRegistration("/api/marine"):undefined;
    sub=await reg?.pushManager.getSubscription()??null;
   } catch { /* Account revocation must still work without browser permissions. */ }
   const result=await request("push.unsubscribe",{organizationId,memberId,...(sub?{endpoint:sub.endpoint}:{})}) as {unsubscribeDevice:boolean};
   if(sub&&result.unsubscribeDevice) await sub.unsubscribe().catch(()=>false);
   if(mounted.current)setMessage("Notificaciones desactivadas para la cuenta.");
  });
 }
 async function copy(value:string,label:string){
  try{await navigator.clipboard.writeText(value);setMessage(label+" copiado.");}
  catch{setMessage("Selecciona y copia el campo manualmente.");}
 }
 const day=(v:Date)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Caracas",year:"numeric",month:"2-digit",day:"2-digit"}).format(v);
 const hasTomorrow=data?.rows.some(r=>day(new Date(r.startAt))===day(new Date(Date.now()+86400000)));
 return <section className="rounded-2xl border border-sky-200 bg-white px-4 text-slate-900">
  <details className="space-y-4 open:pb-4">
  <summary className="min-h-12 cursor-pointer py-3 font-semibold text-sky-950">
    Mis turnos y avisos{data ? " · " + data.rows.length : ""}
    <span className="block text-sm font-normal text-slate-600">{hasTomorrow?"Tienes tareas para mañana":"Tareas, calendario y notificaciones"}</span>
  </summary>
  <h2 className="text-xl font-bold">Mis tareas de todos los tours</h2>
  <p className="text-sm text-slate-600">Próximos 90 días · Horario de Caracas</p>
  {hasTomorrow&&<p role="status" className="rounded-xl bg-amber-50 p-3">Tienes tareas para mañana.</p>}
  {!data?<p>Cargando tareas…</p>:data.rows.length===0?<p>No tienes tareas pendientes o en curso.</p>:
   <ul className="space-y-3">{data.rows.map((r,i)=><li key={i} className="rounded-xl bg-slate-50 p-3">
    <strong>{date(r.startAt)} – {date(r.endAt)}</strong>
    <ul className="mt-2 space-y-1">{r.items.map((item,j)=><li key={j}>{item.label} · {item.quantity} · {item.status}</li>)}</ul>
   </li>)}</ul>}
  {data&&<div className="space-y-3 border-t pt-3">
   <h3 className="font-bold">Calendario privado</h3>
   <p className="text-sm">Suscríbete con un calendario compatible con autenticación básica. Las credenciales caducan a los 180 días. Al crear otras, las anteriores dejan de funcionar. Los eventos ya descargados pueden seguir visibles.</p>
   {!data.calendar.enabled&&<p>Suscripción no disponible por ahora.</p>}
    {data.calendar.active&&<p>Suscripción activa hasta {data.calendar.expires?date(data.calendar.expires):""}.</p>}
    <div className="flex flex-wrap gap-2">{data.calendar.enabled&&<button className={button} disabled={busy} onClick={calendar}>{data.calendar.active?"Renovar credenciales":"Crear credenciales"}</button>}
    {data.calendar.active&&<button className={button} disabled={busy} onClick={revoke}>Revocar acceso</button>}</div>
    <ol className="list-decimal space-y-1 pl-5 text-sm">
     <li>En Android instala ICSx⁵ y elige añadir una suscripción por URL.</li>
     <li>Introduce la URL. Cuando solicite autenticación, usa el usuario y la contraseña de abajo.</li>
     <li>Selecciona el calendario de destino y permite la sincronización. La frecuencia depende de ICSx⁵ y de Android.</li>
    </ol>
    {credentials&&<div className="space-y-2">
     {([["URL",credentials.url],["Usuario",credentials.username],["Contraseña",credentials.password]] as const).map(([label,value])=>
      <div key={label} className="space-y-1">
       <label className="block text-sm">{label}<input className="w-full rounded border p-2" value={value} readOnly onFocus={e=>e.target.select()}/></label>
       <button className={button} onClick={()=>void copy(value,label)}>Copiar {label}</button>
      </div>)}
     <p className="text-sm">Guarda la contraseña de forma privada. Solo se muestra al crearla.</p>
    </div>}

  </div>}
  {data&&<div className="space-y-2 border-t pt-3">
   <h3 className="font-bold">Avisos de tareas</h3>
   <p className="text-sm">Avisos genéricos para cambios y tareas de mañana. En Android Chrome, pueden llegar con el navegador cerrado si el dispositivo lo permite.</p>
   {!data.push.available&&<p>Notificaciones push no disponibles. Consulta esta sección para ver tus tareas.</p>}
   <div className="flex flex-wrap gap-2">
    {data.push.available&&<button className={button} disabled={busy} onClick={enablePush}>Activar en este dispositivo</button>}
    {data.push.enabled&&<button className={button} disabled={busy} onClick={disablePush}>Desactivar para la cuenta</button>}
   </div>
   <button type="button" className="inline-flex min-h-11 items-center underline" onClick={()=>window.open("https://wa.me/?text="+encodeURIComponent("Consulta tus tareas en "+window.location.origin+"/nautica"),"_blank","noopener,noreferrer")}>Abrir borrador genérico en WhatsApp</button>
  </div>}
  </details>
  {message&&<p role="status" className="pb-3 text-sm">{message}</p>}
 </section>;
}
export function TurnosPanel({organizationId,memberId}:{organizationId:string;memberId:string}){
 return <Panel key={JSON.stringify([organizationId,memberId])} organizationId={organizationId} memberId={memberId}/>;
}
