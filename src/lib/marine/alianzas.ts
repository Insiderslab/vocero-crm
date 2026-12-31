import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb, getSql } from "@/lib/db";
import { contact } from "@/lib/db/schema";
import { scoped } from "@/lib/db/tenant";
import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { MarineError } from "@/server/marine/repository";
import { ingestAgencies, prospectDraft, type Prospect } from "./agencies";
import { currentActor, withStore, readSnapshot, type Actor, type StoreSql } from "./store";
import { readDirectory } from "./directorio";
import { kitConfig, kitRequest, type KitWorker } from "./kit-worker";
import { findKitRecipient, recentKitRequests, sendKitReply } from "./kit-channel";

type Stage = "new" | "contacted" | "accepted" | "approved" | "excluded";
type Invite = { hash:string; expires:number; generation:string };
type Evidence = { termsVersion:string; at:string; generation:string };
type Attempt = { state:"reserved"|"accepted"|"suppressed"|"uncertain"; at:string };
type Agency = Prospect & { id:string; source:"CRM"|"Reserva"|"URL"|"AVAVIT"; stage:Stage; next:string; updatedAt:string; kitUrl:string; aliases:string[]; instagram?:string; invite?:Invite; evidence?:Evidence; referral?:string; kitRevision?:string; kitAttempt?:Attempt };
type State = { schemaVersion:1; version:number; rows:Agency[]; defaultKitUrl?:string; kitRevision?:string };
const initial = ():State => ({ schemaVersion:1, version:0, rows:[] });
export const TERMS_VERSION = "2026-12-29";
const DAY = 86400000;
const normalize = (s:string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const compact = (s:string) => normalize(s).replaceAll(" ","");
function matches(r:Agency,name:string,host="",instagram="") {
  const keys=(n:string,h:string,i:string) => [n,h,h.split(".")[0]??"",i].map(compact).filter(Boolean);
  const known=new Set([...keys(r.name,r.host,r.instagram??""),...r.aliases.map(compact)]);
  return keys(name,host,instagram).some(k=>known.has(k));
}
const business = /\b(agencia|agencias|agency|travel|tour|tours|turismo|turistica|turistico|operador|operator|excursiones)\b/;
function fail(status:number,code:string,message:string):never { throw new MarineError(status,code,message); }
async function authorize(s:Actor, tx?:StoreSql) {
  if(!s.organizationId || !s.userId || !s.memberId) fail(403,"forbidden","Acceso denegado.");
  const fresh=await currentActor(s.organizationId,s.userId,tx);
  if(!fresh || fresh.memberId!==s.memberId || !["owner","admin"].includes(fresh.role)) fail(403,"forbidden","Solo dirección puede gestionar alianzas.");
}
function validateState(s:State) {
  if(s.schemaVersion!==1 || !Array.isArray(s.rows)) fail(409,"state_version","Versión de datos no compatible.");
}
function rank(r:Agency) { return Number(r.morrocoy)*4+Number(r.b2b)*2+Number(r.fullDay); }
function present(state:State) {
  validateState(state);
  const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Caracas"}).format(new Date());
  const urgency=(r:Agency)=>r.stage==="excluded"?5:r.stage==="contacted"&&r.next<=today?0:r.stage==="accepted"?1:r.stage==="approved"?2:r.stage==="new"&&!!r.reason?3:4;
  return {version:state.version,defaultKitUrl:state.defaultKitUrl??"",rows:[...state.rows].sort((a,b)=>urgency(a)-urgency(b)||rank(b)-rank(a)||a.name.localeCompare(b.name,"es")).map(r=>({
    id:r.id,name:r.name,host:r.host,url:r.url,instagram:r.instagram??"",source:r.source,stage:r.stage,next:r.next,kitUrl:r.kitUrl,referral:r.referral??"",
    morrocoy:r.morrocoy,b2b:r.b2b,fullDay:r.fullDay,reason:r.reason,score:rank(r),
    kitAttempt:r.kitAttempt,hasInvite:!!r.invite, inviteExpires:r.invite?.expires??null, hasEvidence:!!r.evidence,
    nextAction:r.stage==="excluded"?"Excluida":r.stage==="approved"?"Revisar el kit":r.stage==="accepted"?"Revisar y aprobar":r.stage==="contacted"?(r.next<today?"Seguimiento vencido":r.next===today?"Dar seguimiento hoy":"Dar seguimiento"):r.reason?"Preparar contacto":"Calificar candidato",
    draft:r.stage==="contacted"?`Hola, equipo de ${r.name}. ¿Pudieron revisar nuestra propuesta de colaboración para experiencias en catamarán en Morrocoy? Quedamos atentos a sus comentarios.`:r.stage==="approved"&&r.kitUrl?`Hola, equipo de ${r.name}. Gracias por confirmar su interés. Les compartimos el material de presentación para su revisión: ${r.kitUrl}. Quedamos atentos a sus preguntas.`:r.stage==="new"&&r.reason?prospectDraft(r):""
  }))};
}
const textField=z.string().trim().min(1).max(160);
const base={version:z.number().int().nonnegative()}, id=z.string().uuid();
const command=z.discriminatedUnion("action",[
 z.object({...base,action:z.literal("scan")}).strict(),
 z.object({...base,action:z.literal("import"),urls:z.string().min(1).max(12000)}).strict(),
 z.object({...base,action:z.literal("avavit"),key:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 z.object({...base,action:z.literal("qualify"),id,name:textField,morrocoy:z.boolean(),b2b:z.boolean(),fullDay:z.boolean(),reason:textField}).strict(),
 z.object({...base,action:z.literal("contact"),id,next:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict(),
 z.object({...base,action:z.literal("followup"),id,next:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict(),
 z.object({...base,action:z.literal("accept"),id}).strict(),
 z.object({...base,action:z.literal("approve"),id}).strict(),
 z.object({...base,action:z.literal("exclude"),id}).strict(),
 z.object({...base,action:z.literal("invite"),id}).strict(),
 z.object({...base,action:z.literal("defaultKit"),url:z.string().max(512),confirmed:z.literal(true)}).strict(),
 z.object({...base,action:z.literal("removeDefaultKit")}).strict(),
 z.object({...base,action:z.literal("removeKit"),id}).strict(),
 z.object({...base,action:z.literal("kit"),id,url:z.string().max(512),confirmed:z.literal(true)}).strict()
]);
async function discover(org:string):Promise<{name:string;source:"CRM"|"Reserva"}[]> {
 const contacts=await getDb().select({name:contact.name}).from(contact)
 .where(scoped(contact.organizationId,org,sql`lower(${contact.name}) ~ '(agencia|agency|travel|tour|turismo|operador|excursiones)'`,sql`${contact.archivedAt} is null`)).limit(500);
 const bookings=await getSql()`select distinct left(b.value->>'agency',160) as name from marine_trip t cross join lateral jsonb_array_elements(coalesce(t.payload->'bookings','[]'::jsonb)) b(value) where t.organization_id=${org} and coalesce(b.value->>'agency','')<>'' limit 500`;
 return [...contacts.filter(r=>business.test(normalize(r.name))).map(r=>({name:r.name,source:"CRM" as const})),...bookings.map(r=>({name:String(r.name),source:"Reserva" as const}))];
}
function addName(state:State,name:string,source:"CRM"|"Reserva") {
 name=name.trim().slice(0,160);
 if(!normalize(name)||state.rows.some(r=>matches(r,name))) return;
 if(state.rows.length>=1000) fail(422,"limit","Se alcanzó el límite de candidatos.");
 state.rows.push({id:randomUUID(),name,source,host:"",url:"",morrocoy:false,b2b:false,fullDay:false,hints:[],reason:"",objection:"",excluded:false,stage:"new",next:"",updatedAt:new Date().toISOString(),kitUrl:"",aliases:[normalize(name)]});
}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
function equalHash(a:string,b:string) {
 return /^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
}
function driveUrl(raw:string):string {
 let u:URL; try {u=new URL(raw);} catch {return fail(422,"invalid_url","Enlace de Drive no válido.");}
 if(u.protocol!=="https:"||u.hostname!=="drive.google.com"||u.port||u.username||u.password||!/^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,150}\/?$/.test(u.pathname))
   fail(422,"invalid_url","Use un enlace público de carpeta de Drive.");
 return "https://drive.google.com"+u.pathname;
}
function inviteUrl(org:string,r:Agency):string {
 const nonce=randomBytes(32).toString("base64url"), generation=randomUUID(), expires=Date.now()+30*DAY;
 const claim=JSON.stringify(["bambola-alianza-v1",org,r.id,nonce,generation]);
 const token=Buffer.from(JSON.stringify(encryptSecret(claim))).toString("base64url");
 const baseUrl=new URL(getEnv().APP_BASE_URL);
 if(baseUrl.protocol!=="https:" && !(baseUrl.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(baseUrl.hostname))) fail(503,"unavailable","Se requiere HTTPS.");
 r.invite={hash:hash(token),expires,generation};
 return new URL("/nautica#alianza="+token,baseUrl).href;
}
async function directoryFor(state:State) {
 const d=await readDirectory();
 return {...d,rows:d.rows.filter(x=>!state.rows.some(r=>matches(r,x.name,x.host,x.instagram)))};
}
export async function getAgencias(s:Actor) {
 await authorize(s);
 return withStore("agencias:"+s.organizationId,initial,async (state,tx)=>{await authorize(s,tx);return {...present(state),organizationId:s.organizationId,kitWorkerConfigured:!!(await kitConfig(s.organizationId)),directory:await directoryFor(state)};});
}
export async function postAgencias(s:Actor,raw:unknown) {
 await authorize(s);
 if(!raw||typeof raw!=="object"||(raw as Record<string,unknown>).organizationId!==s.organizationId) fail(403,"organization_mismatch","La organización cambió. Actualiza la página.");
 const {organizationId:_org,...body}=raw as Record<string,unknown>; void _org;
 const parsed=command.safeParse(body);
 if(!parsed.success) fail(422,"invalid_input","Revisa los datos de la solicitud.");
 const c=parsed.data;
 const candidates=c.action==="scan"?await discover(s.organizationId):[];
 return withStore("agencias:"+s.organizationId,initial,async (state,tx)=>{
  await authorize(s,tx); validateState(state);
  if(state.version!==c.version) fail(409,"version_conflict","Los datos cambiaron. Actualiza antes de continuar.");
  let warnings:string[]=[], invitationUrl:string|undefined;
  if(c.action==="defaultKit" || c.action==="removeDefaultKit"){
   state.defaultKitUrl=c.action==="defaultKit"?driveUrl(c.url):"";
   state.kitRevision=randomUUID();
  } else if(c.action==="scan") for(const r of candidates) addName(state,r.name,r.source);
  else if(c.action==="import") {
   const result=ingestAgencies(c.urls,s.organizationId,state.rows); warnings=result.errors;
   for(const r of result.rows.slice(state.rows.length)){
    if(state.rows.length>=1000) fail(422,"limit","Se alcanzó el límite de candidatos.");
    if(state.rows.some(x=>matches(x,r.name,r.host))){warnings.push("Dominio o nombre ya registrado.");continue;}
    state.rows.push({...r,id:randomUUID(),source:"URL",stage:"new",next:"",updatedAt:new Date().toISOString(),kitUrl:"",aliases:[normalize(r.name)]});
   }
  } else if(c.action==="avavit") {
   const d=await readDirectory();
   if(d.stale||!d.refreshedAt) fail(409,"directory_stale","Directorio no actualizado.");
   const row=d.rows.find(x=>x.key===c.key);
   if(!row||state.rows.some(x=>matches(x,row.name,row.host,row.instagram))) fail(409,"duplicate","El candidato ya existe o no está disponible.");
   if(state.rows.length>=1000) fail(422,"limit","Se alcanzó el límite de candidatos.");
   state.rows.push({id:randomUUID(),name:row.name,host:row.host,url:row.host?"https://"+row.host:"",instagram:row.instagram,source:"AVAVIT",stage:"new",next:"",updatedAt:new Date().toISOString(),kitUrl:"",aliases:[normalize(row.name)],morrocoy:normalize(row.state)==="falcon",b2b:false,fullDay:false,hints:[],reason:"",objection:"",excluded:false});
  } else {
   const r=state.rows.find(x=>x.id===c.id);
   if(!r) fail(404,"not_found","Candidato no encontrado.");
   if(r.stage==="excluded") fail(409,"excluded","La exclusión es permanente.");
   if(c.action==="qualify"){
    if(r.stage!=="new") fail(409,"invalid_stage","Solo se califican candidatos nuevos.");
    if(state.rows.some(x=>x.id!==r.id&&matches(x,c.name))) fail(409,"duplicate","Ya existe ese nombre.");
    r.aliases=[...new Set([...r.aliases,normalize(r.name),normalize(c.name)])];
    Object.assign(r,{name:c.name,morrocoy:c.morrocoy,b2b:c.b2b,fullDay:c.fullDay,reason:c.reason});
   } else if(c.action==="exclude"){
    r.stage="excluded";r.excluded=true;r.kitUrl="";r.next="";delete r.invite;
   } else if(c.action==="contact"||c.action==="followup"){
    if(Number.isNaN(Date.parse(c.next))||new Date(c.next).toISOString().slice(0,10)!==c.next) fail(422,"invalid_date","Fecha no válida.");
    if(c.action==="contact"?r.stage!=="new"||!r.reason:r.stage!=="contacted") fail(409,"invalid_stage","Completa el paso anterior.");
    r.stage="contacted";r.next=c.next;
   } else if(c.action==="invite"){
    if(r.stage!=="contacted"&&!(r.evidence&&(r.stage==="accepted"||r.stage==="approved"))) fail(409,"invalid_stage","Registra primero el contacto.");
    invitationUrl=inviteUrl(s.organizationId,r);
   } else if(c.action==="accept"){
    if(r.stage!=="contacted"||r.invite) fail(409,"invalid_stage","La aceptación se registra desde la invitación.");
    r.stage="accepted";r.next="";
   } else if(c.action==="approve"){
    if(r.stage!=="accepted"||(r.invite&&(!r.evidence||r.evidence.termsVersion!==TERMS_VERSION||r.invite.expires<=Date.now()))) fail(409,"invalid_stage","Se requiere aceptación vigente.");
    r.stage="approved";
    if(r.evidence && !r.referral) r.referral=randomBytes(8).toString("hex").toUpperCase();
   } else if(c.action==="kit"||c.action==="removeKit"){
    if(r.stage!=="approved") fail(409,"invalid_stage","Se requiere aprobación.");
    r.kitUrl=c.action==="kit"?driveUrl(c.url):"";
    r.kitRevision=randomUUID();
   }
   r.updatedAt=new Date().toISOString();
  }
  state.version++;
  return {...present(state),organizationId:s.organizationId,warnings,...(invitationUrl?{invitationUrl}:{}),kitWorkerConfigured:!!(await kitConfig(s.organizationId)),directory:await directoryFor(state)};
 });
}

const publicCommand=z.discriminatedUnion("action",[
 z.object({action:z.literal("view"),token:z.string().min(20).max(2048)}).strict(),
 z.object({action:z.literal("accept"),token:z.string().min(20).max(2048),termsVersion:z.string().max(40)}).strict(),
 z.object({action:z.literal("decline"),token:z.string().min(20).max(2048)}).strict()
]);
function invalid():never {return fail(404,"invalid_invitation","Solicita un enlace nuevo a La Bambola.");}
function locate(token:string):{org:string;id:string;generation:string} {
 try {
  if(!/^[A-Za-z0-9_-]+$/.test(token)) return invalid();
  const encoded=Buffer.from(token,"base64url");
  if(encoded.toString("base64url")!==token) return invalid();
  const envelope=JSON.parse(encoded.toString("utf8"));
  const value=JSON.parse(decryptSecret(envelope));
  if(!Array.isArray(value)||value.length!==5||value[0]!=="bambola-alianza-v1"||
    !z.string().min(1).max(160).safeParse(value[1]).success||!id.safeParse(value[2]).success||
    !/^[A-Za-z0-9_-]{43}$/.test(value[3])||!id.safeParse(value[4]).success) return invalid();
  return {org:value[1],id:value[2],generation:value[4]};
 } catch {return invalid();}
}
function validRow(state:State,claim:ReturnType<typeof locate>,token:string):Agency {
 validateState(state);
 const r=state.rows.find(x=>x.id===claim.id);
 if(!r||!r.invite||r.invite.expires<=Date.now()||r.invite.generation!==claim.generation||
   !equalHash(r.invite.hash,hash(token))||r.stage==="excluded"||r.stage==="new") return invalid();
 return r;
}
function requestFor(state:State,r:Agency,config:KitWorker) {
 if (r.stage!=="approved" || r.excluded || !r.referral || !r.invite || r.invite.expires<=Date.now()
    || r.evidence?.termsVersion!==TERMS_VERSION) return null;
 const link=r.kitUrl || state.defaultKitUrl;
 if(!link || driveUrl(link)!==link) return null;
 const revision=JSON.stringify([r.kitRevision, r.kitUrl?null:state.kitRevision]);
 return {link,request:kitRequest(config,r.id,r.invite.generation,link,revision)};
}

async function publicView(state:State,r:Agency,org:string) {
 const approved=r.stage==="approved"&&!!r.evidence&&r.evidence.termsVersion===TERMS_VERSION&&!!r.referral;
 const config=approved && !r.kitAttempt ? await kitConfig(org) : null;
 const option=config && requestFor(state,r,config);
 const whatsappUrl=option && config ? "https://wa.me/"+config.businessPhone+"?text="+encodeURIComponent(option.request) : undefined;
 return {stage:r.stage,termsVersion:TERMS_VERSION,name:r.name,...(approved?{
   referral:r.referral,kitUrl:r.kitUrl||state.defaultKitUrl||"",whatsappUrl,
   kit:{title:"Kit comercial La Bambola",copy:"La Bambola ofrece experiencias en catamarán en Morrocoy. Consulta disponibilidad y condiciones antes de confirmar cada reserva. Comparte únicamente material autorizado por La Bambola."}
 }: {})};
}
export async function publicAlianza(raw:unknown) {
 const parsed=publicCommand.safeParse(raw);
 if(!parsed.success) fail(422,"invalid_input","Solicitud no válida.");
 const c=parsed.data, claim=locate(c.token), scope="agencias:"+claim.org;
 if(c.action==="view"){
  const state=await readSnapshot(scope,initial);
  return publicView(state,validRow(state,claim,c.token),claim.org);
 }
 return withStore(scope,initial,async state=>{
  const r=validRow(state,claim,c.token);
  if(c.action==="accept"){
   if(c.termsVersion!==TERMS_VERSION) fail(409,"terms_changed","Revisa las condiciones actuales.");
   if(r.evidence?.generation===claim.generation&&r.evidence.termsVersion===c.termsVersion&&["accepted","approved"].includes(r.stage)) return publicView(state,r,claim.org);
   if(r.stage!=="contacted") fail(409,"invalid_stage","La solicitud ya fue atendida.");
   r.evidence={termsVersion:c.termsVersion,at:new Date().toISOString(),generation:claim.generation};
   r.stage="accepted";r.next="";
  } else {
   if(r.stage!=="contacted") fail(409,"invalid_stage","La solicitud ya fue atendida.");
   r.stage="excluded";r.excluded=true;r.kitUrl="";r.next="";delete r.invite;
  }
  r.updatedAt=new Date().toISOString();state.version++;
  return c.action==="decline"?{stage:"declined",termsVersion:TERMS_VERSION,name:r.name}:publicView(state,r,claim.org);
 });
}

// The two lock acquisitions are intentional. The first persists the one-shot
// marker before any network call. The second keeps revocation and send ordered.
export async function runKitTick(config:KitWorker) {
 const scope="agencias:"+config.organizationId;
 const recent=new Set(await recentKitRequests(config));
 if(!recent.size) return {status:"idle"};
 const snapshot=await readSnapshot(scope,initial);
 validateState(snapshot);
 for(const candidate of snapshot.rows) {
  if(candidate.kitAttempt) continue;
  const offered=requestFor(snapshot,candidate,config);
  if(!offered || !recent.has(offered.request)) continue;
  const recipient=await findKitRecipient(config,offered.request);
  if(!recipient) continue;
  const reserved=await withStore(scope,initial,async state=>{
   validateState(state);
   const row=state.rows.find(r=>r.id===candidate.id);
   if(!row || row.kitAttempt || requestFor(state,row,config)?.request!==offered.request) return false;
   row.kitAttempt={state:"reserved",at:new Date().toISOString()};
   state.version++;
   return true;
  });
  if(!reserved) continue;
  return withStore(scope,initial,async state=>{
   validateState(state);
   const row=state.rows.find(r=>r.id===candidate.id);
   if(row?.kitAttempt?.state!=="reserved") return {status:"suppressed"};
   const live=await kitConfig(config.organizationId);
   let outcome:Attempt["state"]="suppressed";
   if(live && live.tokenHash===config.tokenHash && requestFor(state,row,live)?.request===offered.request) {
    try { outcome=await sendKitReply(live,offered.request,recipient,offered.link); }
    catch { outcome="uncertain"; }
   }
   row.kitAttempt={state:outcome,at:new Date().toISOString()};
   state.version++;
   return {status:outcome};
  });
 }
 return {status:"idle"};
}
