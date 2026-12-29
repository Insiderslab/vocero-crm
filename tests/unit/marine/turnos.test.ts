import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/marine/store";
import type { MarineTrip } from "@/lib/marine/types";
const state=vi.hoisted(()=>({stores:new Map<string,unknown>(),rows:[] as unknown[],actor:null as unknown,switches:{calendar:true,token:"test",publicKey:"test"},base:"https://example.test"}));
vi.mock("@/lib/marine/store",()=>({
 readSnapshot:async (scope:string,init:()=>unknown)=>state.stores.get(scope)??init(),
 withStore:async (scope:string,init:()=>unknown,fn:(v:unknown)=>Promise<unknown>)=>{
  if(!state.stores.has(scope))state.stores.set(scope,init());
  return fn(state.stores.get(scope));
 },
 currentActor:async()=>state.actor,
 readSwitches:async()=>state.switches
}));
vi.mock("@/lib/db",()=>({getSql:()=>async()=>state.rows.map(raw=>{
  const t=raw as MarineTrip;
  return {id:t.id,status:t.status,start_at:t.startAt,end_at:t.endAt,updated_at:t.updatedAt,revision:t.revision,personal_payload:t.payload};
 })}));
vi.mock("@/lib/env",()=>({getEnv:()=>({ENCRYPTION_KEY:Buffer.alloc(32,7).toString("base64"),APP_BASE_URL:state.base})}));
vi.mock("@/server/marine/repository",()=>({
 MarineError:class extends Error{constructor(public status:number,public code:string,message:string){super(message);}},
 toMarineTrip:(r:unknown)=>r
}));
import { getTurnos, postTurnos, pulse, readCalendar, FCM_ENDPOINT } from "@/lib/marine/turnos";
const actor:Actor={organizationId:"org",userId:"user",memberId:"member",role:"member"};
const identity={organizationId:actor.organizationId,memberId:actor.memberId};
const endpoint="https://fcm.googleapis.com/fcm/send/"+"a".repeat(40);
function trip():MarineTrip{
 return {id:"trip",organizationId:"org",title:"SECRET_TITLE",startAt:"2026-12-30T14:00:00Z",endAt:"2026-12-30T16:00:00Z",updatedAt:"2026-12-29T14:00:00Z",createdAt:"2026-12-29T14:00:00Z",status:"planned",mode:"public",capacity:10,revision:1,
 payload:{schemaVersion:1,bookings:[],passengers:[],payments:[],costs:[],incidents:[],reconciliationRequired:false,reconciliationNote:"SECRET_NOTE",services:[
 {id:"service",bookingId:null,label:"SECRET_LABEL",serviceKind:"paella",quantity:2,status:"pending",assignedMemberId:"member"},
 {id:"other",bookingId:null,label:"SECRET_OTHER",serviceKind:"float",quantity:1,status:"pending",assignedMemberId:"other"}
 ]}} as unknown as MarineTrip;
}
beforeEach(()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-29T15:00:00Z"));
 state.base="https://example.test";state.stores.clear();state.rows=[trip()];state.actor=actor;state.switches={calendar:true,token:"test",publicKey:"test"};
});
describe("personal turns",()=>{
 it("returns only sanitized personal assignments",async()=>{
  const data=await getTurnos(actor);
  expect(data.rows).toHaveLength(1);
  expect(data.rows[0]!.items).toEqual([{label:"Paella",quantity:2,status:"Pendiente"}]);
  expect(JSON.stringify(data.rows)).not.toMatch(/SECRET|other|member/);
  state.actor={...actor,memberId:"changed"};
  await expect(getTurnos(actor)).rejects.toMatchObject({status:403});
 });
 it("rotates, revokes, expires and rechecks calendar membership",async()=>{
  const a=await postTurnos(actor,{...identity,action:"calendar.create"});
  const {url,username,password:token}=a as {url:string;username:string;password:string};
  expect(url).toBe("https://example.test/api/marine?agenda=1");expect(username).toBe("turnos");expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const ics=await readCalendar(token);
  expect(ics).toContain("BEGIN:VALARM");expect(ics).toContain("Paella");expect(ics).not.toContain("SECRET");
  expect(ics).not.toContain("SEQUENCE:");
  const t=state.rows[0] as MarineTrip;
  t.revision+=3;t.updatedAt="2026-12-29T15:22:13Z";
  expect(await readCalendar(token)).toEqual(ics);
  const b=await postTurnos(actor,{...identity,action:"calendar.create"});
  expect(await readCalendar(token)).toBeNull();
  const next=(b as {password:string}).password;
  state.actor={...actor,memberId:"changed"};expect(await readCalendar(next)).toBeNull();
  state.actor=actor;
  await postTurnos(actor,{...identity,action:"calendar.revoke"});expect(await readCalendar(next)).toBeNull();
  const c=await postTurnos(actor,{...identity,action:"calendar.create"});
  vi.advanceTimersByTime(181*86400000);
  expect(await readCalendar((c as {password:string}).password)).toBeNull();
 });
 it("rejects legacy capabilities and malformed credentials",async()=>{
  const {createHash}=await import("node:crypto");
  const token="A".repeat(43);
  state.stores.set("turnos-calendar-v1",{entries:[{locator:createHash("sha256").update(token).digest("hex"),actor,expires:Date.now()+86400000}]});
  expect((await getTurnos(actor)).calendar.active).toBe(false);
  expect(await readCalendar(token)).toBeNull();expect(await readCalendar("bad")).toBeNull();
 });
 it("rejects account mismatches, extra fields, absent consent and arbitrary endpoints",async()=>{
  await expect(postTurnos(actor,{...identity,memberId:"other",action:"calendar.create"})).rejects.toMatchObject({status:403});
  for(const payload of [{action:"calendar.create",extra:1},{action:"push.subscribe",endpoint,consent:false},{action:"push.subscribe",endpoint:"https://127.0.0.1/test",consent:true}]){
   await expect(postTurnos(actor,{...identity,...payload})).rejects.toMatchObject({status:400});
  }
  expect(FCM_ENDPOINT.test(endpoint)).toBe(true);
  expect(FCM_ENDPOINT.test(endpoint+"?redirect=x")).toBe(false);
 });
 it("claims once, ignores stale acknowledgements and sends one withdrawal",async()=>{
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  const first=await pulse({action:"claim"});
  expect(first).toHaveProperty("job.endpoint",endpoint);
  expect(await pulse({action:"claim"})).toEqual({job:null});
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  expect(await pulse({action:"claim"})).toEqual({job:null});
  const receipt=(first as {job:{receipt:string}}).job.receipt;
  (state.rows[0] as MarineTrip).payload.services[0]!.status="cancelled";
  const withdrawal=await pulse({action:"claim"});
  expect(withdrawal).toHaveProperty("job.endpoint",endpoint);
  await pulse({action:"ack",receipt,outcome:"gone"});
  expect(await pulse({action:"claim"})).toEqual({job:null});
  await pulse({action:"ack",receipt:(withdrawal as {job:{receipt:string}}).job.receipt,outcome:"gone"});
  expect((await getTurnos(actor)).push.enabled).toBe(false);
 });
 it("stops after opt-out or membership removal and respects switches",async()=>{
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  state.actor=null;expect(await pulse({action:"claim"})).toEqual({job:null});
  state.actor=actor;await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  await postTurnos(actor,{...identity,action:"push.unsubscribe"});
  expect(await pulse({action:"claim"})).toEqual({job:null});
  state.switches.calendar=false;
  expect((await getTurnos(actor)).calendar.enabled).toBe(true);
  const created=await postTurnos(actor,{...identity,action:"calendar.create"});
  expect(await readCalendar((created as {password:string}).password)).toContain("BEGIN:VCALENDAR");
  state.base="http://example.test";
  expect((await getTurnos(actor)).calendar.enabled).toBe(false);
  await expect(postTurnos(actor,{...identity,action:"calendar.create"})).rejects.toMatchObject({status:503});
  expect(await readCalendar((created as {password:string}).password)).toBeNull();
 });
 it("reminds once on the Caracas day before without sending again on the day",async()=>{
  vi.setSystemTime(new Date("2026-12-28T15:00:00Z"));
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  expect(await pulse({action:"claim"})).toHaveProperty("job.endpoint",endpoint);
  expect(await pulse({action:"claim"})).toEqual({job:null});
  vi.advanceTimersByTime(86400000);
  expect(await pulse({action:"claim"})).toHaveProperty("job.endpoint",endpoint);
  expect(await pulse({action:"claim"})).toEqual({job:null});
  vi.advanceTimersByTime(86400000);
  expect(await pulse({action:"claim"})).toEqual({job:null});
 });
 it("only requests browser unsubscribe for the current account endpoint",async()=>{
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  const result=await postTurnos(actor,{...identity,action:"push.unsubscribe",endpoint:endpoint+"b"});
  expect(result).toEqual({ok:true,unsubscribeDevice:false});
  await postTurnos(actor,{...identity,action:"push.subscribe",endpoint,consent:true});
  expect(await postTurnos(actor,{...identity,action:"push.unsubscribe",endpoint})).toEqual({ok:true,unsubscribeDevice:true});
 });
});
