import { createHash, createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import { getSql } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { calendarText, foldCalendarLine } from "@/lib/booking/ical";
import { personalRows } from "./brief";
import type { MarineTrip } from "./types";
import { MarineError } from "@/server/marine/repository";
import { readSnapshot, type StoreSql, withStore, currentActor, readSwitches, type Actor } from "./store";

const DAY = 86400000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const FCM_ENDPOINT = /^https:\/\/fcm[.]googleapis[.]com\/(?:fcm\/send|wp)\/[A-Za-z0-9_:-]{32,512}$/;
const hash = (s:string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const fail = (status:number, code:string, msg:string):never => { throw new MarineError(status,code,msg); };
const same = (a:Actor,b:Actor) => a.organizationId===b.organizationId && a.userId===b.userId && a.memberId===b.memberId;
async function fresh(a:Actor) {
  const b = await currentActor(a.organizationId,a.userId);
  if (!b || !same(a,b)) fail(403,"membership","Acceso al equipo no disponible.");
  return b!;
}
type Row = {startAt:string;endAt:string;items:ReturnType<typeof personalRows>};
type Event = Row & {uid:string};
async function events(a:Actor,connection?:StoreSql):Promise<Event[]> {
  const sql=connection ?? getSql(), now=new Date(), end=new Date(now.getTime()+90*DAY);
  const records=await sql`select t.id,t.organization_id,t.start_at,t.end_at,t.updated_at,t.revision,t.status,
    jsonb_build_object(
      'services',coalesce((select jsonb_agg(jsonb_build_object(
        'bookingId',s->'bookingId','serviceKind',s->'serviceKind','quantity',s->'quantity',
        'status',s->'status','assignedMemberId',s->'assignedMemberId'))
        from jsonb_array_elements(t.payload->'services') s where s->>'assignedMemberId'=${a.memberId}), '[]'::jsonb),
      'bookings',coalesce((select jsonb_agg(jsonb_build_object('id',b->'id','status',b->'status'))
        from jsonb_array_elements(t.payload->'bookings') b), '[]'::jsonb)
    ) as personal_payload
    from marine_trip t where t.organization_id=${a.organizationId} and t.status in ('planned','boarding','underway')
      and t.end_at > ${now.toISOString()} and t.start_at < ${end.toISOString()} order by t.start_at,t.id limit 1001`;
  if(records.length>1000) fail(503,"limit","Demasiados tours para consultar.");
  return records.flatMap(r=>{
    const t={id:String(r.id),status:r.status,startAt:new Date(String(r.start_at)).toISOString(),
      endAt:new Date(String(r.end_at)).toISOString(),updatedAt:new Date(String(r.updated_at)).toISOString(),
      revision:Number(r.revision),payload:r.personal_payload} as MarineTrip;
    const items=personalRows(t,a.memberId);
    if(!items.length) return [];
    items.sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y)));
    const uid=createHmac("sha256",Buffer.from(getEnv().ENCRYPTION_KEY,"base64")).update(JSON.stringify(["turnos-v1",a.organizationId,a.memberId,t.id])).digest("hex");
    return [{uid,startAt:t.startAt,endAt:t.endAt,items}];
  });
}
type Cap = {locator:string;actor:Actor;expires:number;kind?:"basic-v2"};
const calendarLocator = (password:string) => hash("marine-calendar-basic-v2:"+password);
function calendarUrl():URL|null {
  try {
    const url=new URL("/api/marine?agenda=1",getEnv().APP_BASE_URL);
    const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
    if(url.username||url.password) return null;
    if(url.protocol!=="https:"&&!(url.protocol==="http:"&&loopback)) return null;
    return url;
  } catch { return null; }
}
type Caps = {entries:Cap[]};
const caps = <R>(fn:(d:Caps)=>Promise<R>)=>withStore("turnos-calendar-v1",()=>({entries:[] as Cap[]}),fn);
type Subscription = {id:string;actor:Actor;endpoint:string;expires:number;digest:string|null;receipt?:string;claimedAt?:number;remindedDate?:string};
type PushState = {entries:Subscription[]};
const pushes = <R>(fn:(d:PushState,tx:StoreSql)=>Promise<R>)=>withStore("turnos-push-v1",()=>({entries:[] as Subscription[]}),fn);
const live = (x:{expires:number})=>x.expires>Date.now();
const tomorrow = (date:Date) => new Intl.DateTimeFormat("en-CA",{timeZone:"America/Caracas",year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
function digest(es:Event[]) {
  return hash(JSON.stringify(es.map(e=>({startAt:e.startAt,endAt:e.endAt,items:e.items}))));
}
export async function getTurnos(s:Actor) {
  await fresh(s);
  const switches=await readSwitches();
  const [es,cap,sub]=await Promise.all([
    events(s),
    caps(async d=>d.entries.find(x=>x.kind==="basic-v2"&&same(x.actor,s)&&live(x))??null),
    pushes(async d=>d.entries.some(x=>same(x.actor,s)&&live(x)))
  ]);
  return {identity:{organizationId:s.organizationId,memberId:s.memberId},rows:es.map(({startAt,endAt,items})=>({startAt,endAt,items})),
    calendar:{enabled:!!calendarUrl(),active:!!cap,expires:cap?.expires??null},
    push:{available:!!(switches.token&&switches.publicKey),enabled:sub,publicKey:switches.token? switches.publicKey:null}};
}
const subscribeSchema=z.object({action:z.literal("push.subscribe"),endpoint:z.string().regex(FCM_ENDPOINT),consent:z.literal(true)}).strict();
const actionSchema=z.discriminatedUnion("action",[
  z.object({action:z.literal("calendar.create")}).strict(),
  z.object({action:z.literal("calendar.revoke")}).strict(),
  subscribeSchema,
  z.object({action:z.literal("push.unsubscribe"),endpoint:z.string().regex(FCM_ENDPOINT).optional()}).strict()
]);
export async function postTurnos(s:Actor, raw:unknown) {
  await fresh(s);
  const envelope=z.object({organizationId:z.string(),memberId:z.string()}).passthrough().safeParse(raw);
  if(!envelope.success || envelope.data.organizationId!==s.organizationId || envelope.data.memberId!==s.memberId) fail(403,"identity","La cuenta cambió. Actualiza la página.");
  const {organizationId: _org, memberId: _member, ...command}=envelope.data!;
  const parsed=actionSchema.safeParse(command);
  if(!parsed.success) fail(400,"invalid","Solicitud no válida.");
  const a=parsed.data!;
  const switches=await readSwitches();
  if(a.action==="calendar.create"){
    const url=calendarUrl();
    if(!url) return fail(503,"unavailable","Calendario no disponible.");
    return caps(async d=>{
      d.entries=d.entries.filter(x=>live(x)&&!same(x.actor,s));
      if(d.entries.length>=250) fail(503,"limit","Calendario no disponible.");
      const password=secret(), expires=Date.now()+180*DAY;
      d.entries.push({locator:calendarLocator(password),actor:s,expires,kind:"basic-v2"});
      return {url:url.href,username:"turnos" as const,password,expires};
    });
  }
  if(a.action==="calendar.revoke") return caps(async d=>{d.entries=d.entries.filter(x=>!same(x.actor,s));return {ok:true};});
  if(a.action==="push.unsubscribe") return pushes(async d=>{
    const unsubscribeDevice=!!a.endpoint&&d.entries.some(x=>same(x.actor,s)&&x.endpoint===a.endpoint);
    d.entries=d.entries.filter(x=>!same(x.actor,s));
    return {ok:true,unsubscribeDevice};
  });
  if(!switches.token||!switches.publicKey) fail(503,"unavailable","Notificaciones no disponibles.");
  return pushes(async d=>{
    d.entries=d.entries.filter(live);
    if(d.entries.some(x=>x.endpoint===a.endpoint&&!same(x.actor,s))) fail(409,"device_bound","Este dispositivo ya está vinculado.");
    const existing=d.entries.find(x=>same(x.actor,s)&&x.endpoint===a.endpoint);
    if(existing){existing.expires=Date.now()+180*DAY;return {ok:true};}
    d.entries=d.entries.filter(x=>!same(x.actor,s));
    if(d.entries.length>=100) fail(503,"limit","Notificaciones no disponibles.");
    d.entries.push({id:secret(),actor:s,endpoint:a.endpoint,expires:Date.now()+180*DAY,digest:null});
    return {ok:true};
  });
}
const utc=(v:string)=>new Date(v).toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
export async function readCalendar(token:string):Promise<string|null>{
  if(!TOKEN.test(token)||!calendarUrl()) return null;
  const snapshot=await readSnapshot<Caps>("turnos-calendar-v1",()=>({entries:[]}));
  const locator=calendarLocator(token);
  const cap=snapshot.entries.find(x=>x.kind==="basic-v2"&&x.locator===locator&&live(x));
  if(!cap) return null;
  const actor=await currentActor(cap.actor.organizationId,cap.actor.userId);
  if(!actor||!same(actor,cap.actor)) return null;
  const es=await events(actor);
  const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Heili//Marine//ES","CALSCALE:GREGORIAN","X-WR-CALNAME:Tareas personales","REFRESH-INTERVAL;VALUE=DURATION:PT1H"];
  const generated=utc(new Date().toISOString());
  for(const e of es){
    const detail=e.items.map(i=>`${i.label} · ${i.quantity} · ${i.status}`).join("\n");
    lines.push("BEGIN:VEVENT",`UID:${e.uid}@heili-orbit`,`DTSTAMP:${generated}`,`DTSTART:${utc(e.startAt)}`,`DTEND:${utc(e.endAt)}`,"SUMMARY:Tareas personales",`DESCRIPTION:${calendarText(detail+"\nAmerica/Caracas\nConsulta /nautica para ver los detalles.")}`,"CLASS:PRIVATE","BEGIN:VALARM","TRIGGER:-P1D","ACTION:DISPLAY","DESCRIPTION:Tienes tareas personales.","END:VALARM","END:VEVENT");
  }
  return lines.concat("END:VCALENDAR").map(foldCalendarLine).join("\r\n")+"\r\n";
}
const pulseSchema=z.discriminatedUnion("action",[
 z.object({action:z.literal("claim")}).strict(),
 z.object({action:z.literal("ack"),receipt:z.string().regex(TOKEN),outcome:z.enum(["accepted","gone","failed"])}).strict()
]);
export async function pulse(raw:unknown) {
 const p=pulseSchema.safeParse(raw);
 if(!p.success) fail(400,"invalid","Solicitud no válida.");
 const a=p.data!;
 const switches=await readSwitches();
 if(!switches.token||!switches.publicKey) fail(503,"unavailable","Notificaciones no disponibles.");
 return pushes(async (d,tx)=>{
   d.entries=d.entries.filter(live);
   if(a.action==="ack"){
     const sub=d.entries.find(x=>x.receipt===a.receipt && !!x.claimedAt && Date.now()-x.claimedAt<300000);
     if(sub && a.outcome==="gone") d.entries=d.entries.filter(x=>x!==sub);
     if(sub){delete sub.receipt;delete sub.claimedAt;}
     return {ok:true};
   }
   for(const sub of [...d.entries]){
     const actor=await currentActor(sub.actor.organizationId,sub.actor.userId,tx);
     if(!actor||!same(actor,sub.actor)||!FCM_ENDPOINT.test(sub.endpoint)){d.entries=d.entries.filter(x=>x!==sub);continue;}
     const es=await events(actor,tx), current=digest(es);
     const next=tomorrow(new Date(Date.now()+DAY));
     const hasTomorrow=es.some(e=>tomorrow(new Date(e.startAt))===next);
     const reminder=hasTomorrow && sub.remindedDate!==next;
     if(sub.digest===current&&!reminder) continue;
     if(!es.length&&sub.digest===null){sub.digest=current;continue;}
     sub.digest=current;
     if(hasTomorrow) sub.remindedDate=next;
     sub.receipt=secret();sub.claimedAt=Date.now();
     return {job:{receipt:sub.receipt,endpoint:sub.endpoint}};
   }
   return {job:null};
 });
}
export const WORKER_SCRIPT = `
self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("La Bambola", {body:"Consulta tus tareas personales.",tag:"marine-turnos"}));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(clients.openWindow("/nautica"));
});
`;
