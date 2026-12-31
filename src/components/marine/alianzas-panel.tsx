"use client";
import { useCallback, useEffect, useState } from "react";
type Row={id:string;name:string;host:string;url:string;instagram:string;referral:string;source:string;stage:"new"|"contacted"|"accepted"|"approved"|"excluded";morrocoy:boolean;b2b:boolean;fullDay:boolean;reason:string;next:string;kitUrl:string;score:number;nextAction:string;draft:string;hasInvite:boolean;hasEvidence:boolean;kitAttempt?:{state:"reserved"|"accepted"|"uncertain"|"suppressed";at:string}};
type DirectoryRow={key:string;name:string;state:string;municipality:string;host:string;instagram:string;score:number};
type View={organizationId:string;version:number;rows:Row[];defaultKitUrl:string;kitWorkerConfigured:boolean;warnings?:string[];directory:{refreshedAt:string|null;attemptedAt:string|null;failed:boolean;stale:boolean;rows:DirectoryRow[]}};
const box="rounded-xl border border-border p-4 space-y-3";
const field="rounded-lg border border-border bg-background px-3 py-2 text-sm min-w-0 max-w-full";
const button="rounded-lg border border-border px-3 py-2 text-sm font-medium disabled:opacity-50";
const labels:Record<Row["stage"],string>={new:"Por contactar",contacted:"En seguimiento",accepted:"Aceptada",approved:"Aprobada",excluded:"Excluida"};
export function AlianzasPanel({organizationId}:{organizationId:string}) {
 return <Session key={organizationId} organizationId={organizationId}/>;
}
function Session({organizationId}:{organizationId:string}) {
 const [view,setView]=useState<View|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[urls,setUrls]=useState(""),[filter,setFilter]=useState("active"),[search,setSearch]=useState(""),[limit,setLimit]=useState(25),[link,setLink]=useState("");
 const load=useCallback(async()=>{
  const res=await fetch("/api/marine?agencias=1",{cache:"no-store"});
  const data=await res.json();
  if(!res.ok) throw Error(data.error?.message||"No se pudieron cargar las alianzas.");
  if(data.organizationId!==organizationId) throw Error("La organización cambió. Actualiza la página.");
  setView(data as View);
 },[organizationId]);
 useEffect(()=>{void load().catch(e=>setError(String(e.message)));},[load]);
 async function submit(action:string,values:Record<string,unknown>={}) {
  if(!view||busy)return;
  setBusy(true);setError("");setNotice("");setLink("");
  try {
   const res=await fetch("/api/marine?agencias=1",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,organizationId,version:view.version,...values})});
   const data=await res.json();
   if(!res.ok){if(res.status===409)await load();throw Error(data.error?.message||"No se pudo guardar.");}
   if(data.organizationId!==organizationId)throw Error("La organización cambió. Actualiza la página.");
   setView(data as View);
   if(action==="import")setUrls("");
   if(data.invitationUrl)setLink(data.invitationUrl);
   setNotice(data.warnings?.length?data.warnings.join(" · "):"Cambios guardados.");
  }catch(e){setError(e instanceof Error?e.message:"Error de conexión.");}
  finally{setBusy(false);}
 }
 const rows=view?.rows.filter(r=>filter==="all"||(filter==="active"?r.stage!=="excluded":r.stage===filter))??[];
 const directory=view?.directory.rows.filter(r=>[r.name,r.state,r.municipality,r.host,r.instagram].join(" ").toLowerCase().includes(search.toLowerCase()))??[];
 return <section className={box}>
  <header className="space-y-1"><p className="text-xs uppercase tracking-widest text-muted-foreground">Dirección · Desarrollo comercial</p><h2 className="text-xl font-semibold">Alianzas con agencias</h2><p className="text-sm text-muted-foreground">Encuentra agencias, registra el contacto y revisa sus solicitudes de colaboración.</p></header>
  {error&&<p role="alert" className="text-sm text-red-500">{error}</p>}
  {notice&&<p role="status" className="text-sm">{notice}</p>}
  {link&&<div className={box}><p className="text-sm">Invitación válida durante 30 días. Copia el enlace para compartirlo manualmente. Una nueva invitación invalida la anterior.</p><input readOnly value={link} className={field+" w-full"} aria-label="Enlace de invitación"/><Copy text={link} label="Copiar invitación"/></div>}
  {!view?<button className={button} onClick={()=>void load().catch(e=>setError(String(e.message)))}>Cargar alianzas</button>:<>
   <button disabled={busy} className={button} onClick={()=>{setError("");void load().catch(e=>setError(String(e.message)));}}>Actualizar</button>
   <DefaultKit key={view.version} url={view.defaultKitUrl||""} configured={view.kitWorkerConfigured} busy={busy} submit={submit}/>
   <details className={box}><summary className="cursor-pointer font-medium">Directorio AVAVIT · Venezuela</summary>
    <p className="text-sm text-muted-foreground">{view.directory.refreshedAt?"Última actualización · "+view.directory.refreshedAt:"Directorio no disponible"}{view.directory.stale?" · Datos pendientes de actualización":""}{view.directory.failed?" · Falló la última consulta":""}</p>
    <label className="block text-sm">Buscar agencia o región<input className={field+" block w-full"} value={search} onChange={e=>{setSearch(e.target.value);setLimit(25);}}/></label>
    {directory.slice(0,limit).map(r=><div key={r.key} className="border-t border-border pt-3 space-y-1"><p className="font-medium">{r.name}</p><p className="text-sm text-muted-foreground">{r.municipality} · {r.state}</p>{r.host&&<p className="text-sm break-all">{r.host}</p>}{r.instagram&&<p className="text-sm">@{r.instagram}</p>}<button disabled={busy||view.directory.stale} className={button} onClick={()=>void submit("avavit",{key:r.key})}>Añadir candidato</button></div>)}
    {!directory.length&&<p className="text-sm">No hay sugerencias disponibles.</p>}
    {directory.length>limit&&<button className={button} onClick={()=>setLimit(n=>n+25)}>Mostrar más</button>}
   </details>
   <details className={box}><summary className="cursor-pointer font-medium">Otras fuentes</summary>
    <button disabled={busy} className={button} onClick={()=>void submit("scan")}>Buscar en CRM y reservas</button>
    <label className="block text-sm">Una URL HTTPS por línea<textarea className={field+" block w-full"} rows={3} value={urls} onChange={e=>setUrls(e.target.value)}/></label>
    <p className="text-xs text-muted-foreground">Se valida el dominio localmente. No se visita el sitio.</p>
    <button disabled={busy||!urls.trim()} className={button} onClick={()=>void submit("import",{urls})}>Importar</button>
   </details>
   <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">{rows.length} candidatos</p><select aria-label="Filtrar candidatos" className={field} value={filter} onChange={e=>setFilter(e.target.value)}><option value="active">Activos</option><option value="all">Todos</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
   {!rows.length&&<p className="text-sm text-muted-foreground">No hay candidatos en esta vista.</p>}
   {rows.map(r=><Candidate key={r.id+":"+view.version} row={r} busy={busy} submit={submit}/>)}
  </>}
 </section>;
}
function Copy({text,label}:{text:string;label:string}) {
 const [status,setStatus]=useState("");
 return <span><button className={button} onClick={()=>void navigator.clipboard.writeText(text).then(()=>setStatus("Copiado")).catch(()=>setStatus("No se pudo copiar. Selecciona el texto."))}>{label}</button><span role="status" className="ml-2 text-xs">{status}</span></span>;
}
function DefaultKit({url,configured,busy,submit}:{url:string;configured:boolean;busy:boolean;submit:(a:string,v?:Record<string,unknown>)=>Promise<void>}) {
 const [value,setValue]=useState(url),[confirmed,setConfirmed]=useState(false);
 return <details className={box}><summary className="cursor-pointer font-medium">Kit común de agencias</summary>
  <p className="text-sm">WhatsApp opcional · {configured?"Configuración disponible":"Envío deshabilitado: falta configuración"}.</p>
  <label className="block text-sm">Carpeta pública de Drive<input type="url" className={field+" block w-full"} value={value} onChange={e=>{setValue(e.target.value);setConfirmed(false);}}/></label>
  <label className="block text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Revisé manualmente el contenido y confirmo que la carpeta es pública y contiene solo material autorizado.</label>
  <p className="text-xs text-muted-foreground">Quitar el enlace detiene nuevas distribuciones. Los enlaces y las copias existentes pueden seguir accesibles. Retira los permisos en Drive por separado.</p>
  <button disabled={busy||!value.trim()||!confirmed} className={button} onClick={()=>void submit("defaultKit",{url:value,confirmed:true})}>Guardar kit común</button>
  {url&&<button disabled={busy} className={button} onClick={()=>{if(window.confirm("¿Quitar el kit común? Los enlaces existentes pueden seguir accesibles en Drive."))void submit("removeDefaultKit");}}>Quitar kit común</button>}
 </details>;
}
function Candidate({row:r,busy,submit}:{row:Row;busy:boolean;submit:(a:string,v?:Record<string,unknown>)=>Promise<void>}) {
 const [name,setName]=useState(r.name),[reason,setReason]=useState(r.reason),[flags,setFlags]=useState([r.morrocoy,r.b2b,r.fullDay]),[date,setDate]=useState(r.next),[url,setUrl]=useState(r.kitUrl),[confirmed,setConfirmed]=useState(false);
 const send=(a:string,v:Record<string,unknown>={})=>void submit(a,{id:r.id,...v});
 return <details className={box}><summary className="cursor-pointer"><span className="font-semibold">{r.name}</span><span className="ml-2 text-xs text-muted-foreground">{labels[r.stage]} · {r.source}</span><span className="block text-sm mt-1">Próximo paso · {r.nextAction}</span></summary>
  {r.host&&<p className="text-sm break-all">{r.host}</p>}
  {r.instagram&&<p className="text-sm">@{r.instagram}</p>}
  {r.referral&&<p className="text-sm">Referencia comercial · <strong>{r.referral}</strong></p>}
  {r.kitAttempt&&<p className="text-sm">Solicitud WhatsApp · {{reserved:"Reservada",accepted:"Aceptada por el proveedor",uncertain:"Resultado incierto",suppressed:"Suprimida"}[r.kitAttempt.state]} · {r.kitAttempt.at}. No se reintentará automáticamente.</p>}
  {r.stage==="new"&&<div className="space-y-2"><label className="block text-sm">Nombre comercial<input className={field+" block w-full"} value={name} onChange={e=>setName(e.target.value)}/></label>
   <div className="flex flex-wrap gap-3">{["Morrocoy","B2B","Full day"].map((label,i)=><label key={label} className="text-sm"><input type="checkbox" checked={flags[i]} onChange={e=>setFlags(old=>old.map((v,j)=>i===j?e.target.checked:v))}/> {label}</label>)}</div>
   <label className="block text-sm">Motivo de calificación<input className={field+" block w-full"} value={reason} onChange={e=>setReason(e.target.value)}/></label>
   <button disabled={busy||!name.trim()||!reason.trim()} className={button} onClick={()=>send("qualify",{name,reason,morrocoy:flags[0],b2b:flags[1],fullDay:flags[2]})}>Guardar calificación</button></div>}
  {r.draft&&<div className="rounded-lg bg-muted p-3 text-sm space-y-2"><p className="font-medium">Borrador para revisar</p><p>{r.draft}</p><Copy text={r.draft} label="Copiar borrador"/></div>}
  {((r.stage==="new"&&!!r.reason)||r.stage==="contacted")&&<div className="space-y-2"><label className="block text-sm">Próximo seguimiento<input type="date" className={field+" block"} value={date} onChange={e=>setDate(e.target.value)}/></label><button disabled={busy||!date} className={button} onClick={()=>send(r.stage==="new"?"contact":"followup",{next:date})}>{r.stage==="new"?"Registrar contacto realizado":"Registrar seguimiento"}</button></div>}
  {(r.stage==="contacted"||((r.stage==="accepted"||r.stage==="approved")&&r.hasEvidence))&&<button disabled={busy} className={button} onClick={()=>send("invite")}>{r.hasInvite?"Reemitir invitación":"Crear invitación"}</button>}
  {r.stage==="contacted"&&!r.hasInvite&&<button disabled={busy} className={button} onClick={()=>send("accept")}>Registrar aceptación manual confirmada</button>}
  {r.stage==="accepted"&&<button disabled={busy} className={button} onClick={()=>send("approve")}>Aprobar alianza</button>}
  {r.stage==="approved"&&<div className="space-y-2"><label className="block text-sm">Carpeta pública de Drive · excepción individual<input type="url" className={field+" block w-full"} value={url} onChange={e=>{setUrl(e.target.value);setConfirmed(false);}}/></label><label className="block text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Revisé manualmente la carpeta y confirmo que es pública y contiene material autorizado.</label><p className="text-xs text-muted-foreground">Sin excepción se usa el kit común. Los enlaces y las copias existentes pueden seguir accesibles. Retira los permisos en Drive por separado.</p><button disabled={busy||!url.trim()||!confirmed} className={button} onClick={()=>send("kit",{url,confirmed:true})}>Guardar enlace del kit</button>{r.kitUrl&&<button disabled={busy} className={button} onClick={()=>{if(window.confirm("¿Quitar la excepción individual? Los enlaces existentes pueden seguir accesibles en Drive."))send("removeKit");}}>Quitar excepción individual</button>}</div>}
  {r.stage!=="excluded"&&<button disabled={busy} className={button+" text-red-500"} onClick={()=>{if(window.confirm("La exclusión es permanente. ¿Continuar?"))send("exclude");}}>Excluir permanentemente</button>}
 </details>;
}
