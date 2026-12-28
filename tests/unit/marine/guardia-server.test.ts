import { describe, expect, it, vi, beforeEach } from "vitest";
import { isServiceActive, SERVICE_LABELS } from "@/lib/marine/guardia";
import { parseMarineCommand } from "@/lib/marine/validation";
import { executeMarine, readMemberBrief, readMarine } from "@/server/marine/repository";
import { projectTrip } from "@/server/marine/projection";
import { prepareTasks } from "@/components/marine/crew-tasks";
import type { MarineTrip } from "@/lib/marine/types";
const db = vi.hoisted(() => ({ sql: vi.fn(), tx: vi.fn() }));
vi.mock("@/lib/db", () => ({ getSql: () => db.sql }));
const payload = () => ({
 schemaVersion: 1 as const, bookings: ["confirmed","waitlist","cancelled"].map(status => ({
 id: status, reference: "", customerName: "", customerPhone: "", seats: 1, status: status as "confirmed"|"waitlist"|"cancelled", agency: "", totalMinor: 0, currency: "USD" as const, createdAt: "2026-01-01"
 })), passengers: [], services: [{id:"s",bookingId:"waitlist",label:"Free",quantity:1,status:"pending" as const,assignedTo:"",unitAmountMinor:0,currency:"USD" as const,createdAt:"2026-01-01"}], payments: [],costs:[],incidents:[],reconciliationRequired:false,reconciliationNote:""
});
const trip = (): MarineTrip => ({id:"trip",organizationId:"org",title:"Test",startAt:"2026-01-01",endAt:"2026-01-02",mode:"public",capacity:10,status:"planned",revision:1,createdAt:"2026-01-01",updatedAt:"2026-01-01",payload:payload()});
const row = () => ({id:"trip",organization_id:"org",title:"Test",start_at:"2026-01-01",end_at:"2026-01-02",mode:"public",capacity:10,status:"planned",revision:1,created_at:"2026-01-01",updated_at:"2026-01-01",payload:payload()});
const base={requestId:"123e4567-e89b-42d3-a456-426614174000",tripId:"trip"};
beforeEach(()=>{ vi.stubEnv("APP_BASE_URL","http://127.0.0.1:3130"); vi.stubEnv("DATABASE_URL","postgresql://test@127.0.0.1:55436/test"); vi.stubEnv("BETTER_AUTH_SECRET","synthetic-marine-unit-test-secret"); vi.stubEnv("ENCRYPTION_KEY",Buffer.alloc(32,7).toString("base64")); vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN","synthetic-token"); vi.resetAllMocks(); db.sql.mockImplementation(async (strings:TemplateStringsArray)=> { const q=strings.join("?"); return q.includes("join") ? [] : []; }); Object.assign(db.sql,{begin:async (fn:(tx:typeof db.tx)=>unknown)=>fn(db.tx)}); db.tx.mockImplementation(async (strings:TemplateStringsArray)=> strings.join("?").includes("for update") ? [row()] : []); });
describe("guardia",()=>{
 it("allows only open tours and confirmed or tour-level services",()=>{
 for(const status of ["planned","boarding","underway"] as const) {
 const t={...trip(),status}; expect(isServiceActive({...t,bookings:t.payload.bookings},null)).toBe(true);
 expect(isServiceActive({...t,bookings:t.payload.bookings},"confirmed")).toBe(true);
 for(const id of ["waitlist","cancelled","missing"]) expect(isServiceActive({...t,bookings:t.payload.bookings},id)).toBe(false);
 }
 for(const status of ["completed","cancelled"] as const) expect(isServiceActive({status,bookings:[]},null)).toBe(false);
 });
 it("validates preset or free label and projects kind without financial data",()=>{
 expect(parseMarineCommand({...base,action:"addService",serviceKind:"paella",quantity:2}).success).toBe(true);
 expect(parseMarineCommand({...base,action:"addService",quantity:2}).success).toBe(false);
 const t=trip(); t.payload.services.push({...t.payload.services[0]!,id:"preset",serviceKind:"paella",label:SERVICE_LABELS.paella});
 const view=projectTrip(t,"member"); expect(view.services[1]?.serviceKind).toBe("paella"); expect(view.services[1]).not.toHaveProperty("unitAmountMinor");
 });
 it("carries a confirmed booking into the crew task list, then excludes it after cancellation",()=>{
   const t=trip();
   t.payload.services.push({...t.payload.services[0]!,id:"preset",serviceKind:"paella",label:SERVICE_LABELS.paella,
     bookingId:"confirmed",quantity:2,assignedMemberId:"m"});
   const view=()=>prepareTasks({trip:projectTrip(t,"member"),team:[{id:"m",name:"Cocina"}],currentMemberId:"m"},"Mis tareas");
   expect(view().totals.paella).toBe(2);
   t.payload.bookings[0]!.status="cancelled";
   expect(view().totals.paella).toBe(0);
   expect(view().open).toHaveLength(0);
 });
 it("rejects direct additions and changes on suspended bookings for admin and crew",async()=>{
 for(const [role,action] of [["admin","addService"],["member","addServiceRequest"]] as const){
 const c=parseMarineCommand({...base,action,bookingId:"waitlist",label:"Test",quantity:1}); if(!c.success) throw Error("invalid fixture");
 await expect(executeMarine("org","user",role,c.data)).rejects.toMatchObject({code:"service_suspended"});
 }
 const c=parseMarineCommand({...base,action:"changeServiceStatus",serviceId:"s",status:"doing"}); if(!c.success) throw Error("invalid fixture");
 await expect(executeMarine("org","user","member",c.data)).rejects.toMatchObject({code:"service_suspended"});
 });
 it("requires exactly one matching member and tour",async()=>{
 db.sql.mockResolvedValueOnce([{...row(),member_id:"m"}]); expect((await readMemberBrief("org","user","trip"))?.memberId).toBe("m");
 db.sql.mockResolvedValueOnce([{...row(),member_id:"m"},{...row(),member_id:"n"}]); expect(await readMemberBrief("org","user","trip")).toBeNull();
 db.sql.mockResolvedValueOnce([]); expect(await readMemberBrief("other","user","trip")).toBeNull();
 const q=db.sql.mock.calls[0]!; expect(q.slice(1)).toEqual(["org","user","trip"]); expect((q[0] as TemplateStringsArray).join("?")).toContain("t.organization_id=m.organization_id");
 });
 it("maps identity by user id, rejecting duplicate or missing roster members",async()=>{
 db.sql.mockImplementation(async (s:TemplateStringsArray)=>s.join("?").includes("inner join") ? [{id:"m",user_id:"u",name:"Same"},{id:"n",user_id:"v",name:"Same"}] : []);
 expect((await readMarine("org","member",undefined,"u")).currentMemberId).toBe("m");
 expect((await readMarine("org","member",undefined,"foreign")).currentMemberId).toBeNull();
 db.sql.mockImplementation(async (s:TemplateStringsArray)=>s.join("?").includes("inner join") ? [{id:"m",user_id:"u",name:"Same"},{id:"n",user_id:"u",name:"Same"}] : []);
 expect((await readMarine("org","member",undefined,"u")).currentMemberId).toBeNull();
 });
});

it("persists canonical preset and ignores a supplied free label for a preset",async()=>{
 let stored: unknown;
 db.tx.mockImplementation(async (s:TemplateStringsArray,...values:unknown[])=>{
 const q=s.join("?");
 if(q.includes("for update")) return [row()];
 if(q.includes("update marine_trip")) stored=JSON.parse(String(values[2]));
 if(q.includes("select * from marine_trip") && !q.includes("for update")) return [row()];
 return [];
 });
 const c=parseMarineCommand({...base,action:"addService",serviceKind:"paella",label:"Untrusted",quantity:2,bookingId:"confirmed"});
 if(!c.success) throw Error("invalid fixture");
 await executeMarine("org","user","admin",c.data);
 expect((stored as ReturnType<typeof payload>).services.at(-1)).toMatchObject({label:"Paella",serviceKind:"paella",quantity:2,bookingId:"confirmed"});
});
