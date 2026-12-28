import { describe, expect, it, vi, beforeEach } from "vitest";
import type { MarineTrip } from "@/lib/marine/types";
import { renderMarineBrief } from "@/lib/marine/brief";
import { GET } from "@/app/api/marine/route";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ session:vi.fn(), brief:vi.fn(), read:vi.fn() }));
vi.mock("@/lib/env",()=>({getEnv:()=>({ENCRYPTION_KEY:Buffer.alloc(32,7).toString("base64"),APP_BASE_URL:"http://localhost"})}));
vi.mock("@/lib/auth/session",()=>({requireSession:mocks.session,UnauthorizedError:class UnauthorizedError extends Error{}}));
vi.mock("@/server/marine/repository",()=>({readMemberBrief:mocks.brief,readMarine:mocks.read,executeMarine:vi.fn(),MarineError:class MarineError extends Error{}}));
vi.mock("@/server/marine/http",()=>({readBoundedJson:vi.fn()}));

function fixture():MarineTrip {
 return {id:"PRIVATE_TRIP",organizationId:"PRIVATE_ORG",title:"PRIVATE_TITLE",startAt:"2026-12-29T14:00:00Z",endAt:"2026-12-29T16:00:00Z",updatedAt:"2026-12-28T15:00:00Z",createdAt:"2026-12-28T15:00:00Z",status:"planned",mode:"public",capacity:10,revision:4,
 payload:{schemaVersion:1,bookings:[{id:"b",status:"confirmed"},{id:"w",status:"waitlist"},{id:"c",status:"cancelled"}],services:[
 {id:"s",bookingId:"b",label:"PRIVATE_LABEL",serviceKind:"paella",quantity:2,status:"pending",assignedMemberId:"member1"},
 {id:"legacy",bookingId:null,label:"PRIVATE_LEGACY",quantity:1,status:"doing",assignedMemberId:"member1"},
 {id:"w",bookingId:"w",label:"PRIVATE_WAIT",quantity:1,status:"pending",assignedMemberId:"member1"},
 {id:"c",bookingId:"c",label:"PRIVATE_CANCEL",quantity:1,status:"pending",assignedMemberId:"member1"},
 {id:"other",bookingId:null,label:"PRIVATE_OTHER",quantity:1,status:"pending",assignedMemberId:"member2"},
 {id:"unverified",bookingId:null,label:"PRIVATE_NAME",quantity:1,status:"pending",assignedTo:"Same name"},
 {id:"done",bookingId:null,label:"PRIVATE_DONE",quantity:1,status:"done",assignedMemberId:"member1"}
 ],passengers:[],payments:[],costs:[],incidents:[],reconciliationRequired:false,reconciliationNote:"PRIVATE_NOTE"}} as unknown as MarineTrip;
}
const request=(query:string)=>new NextRequest("http://localhost/api/marine?"+query);
beforeEach(()=>{vi.clearAllMocks();mocks.session.mockResolvedValue({role:"member",organizationId:"org",userId:"user"});mocks.brief.mockResolvedValue({trip:fixture(),memberId:"member1"});});

describe("personal marine exports",()=>{
 it("limits both formats to verified open assignments and safe labels",()=>{
  const trip=fixture(), ics=renderMarineBrief(trip,"member1","ics")!, eml=renderMarineBrief(trip,"member1","email")!;
  const body=Buffer.from(eml.split("\r\n\r\n")[1]!.replace(/\s/g,""),"base64").toString("utf8");
  for(const text of [ics.replace(/\r\n /g,""),body]){
   expect(text).toContain("Paella");expect(text).toContain("Otra tarea");expect(text).toContain("America/Caracas");
   expect(text).not.toContain("PRIVATE_");expect(text).not.toContain("member1");expect(text).not.toContain("member2");
  }
  expect(eml).toContain("X-Unsent: 1");expect(eml).not.toMatch(/^(To|From|Cc|Bcc):/im);
  expect(ics).toContain("DTSTART:20261229T140000Z");expect(ics).toContain("SEQUENCE:4");
  expect(ics.split("\r\n").every(l=>Buffer.byteLength(l)<=75)).toBe(true);
 });
 it("keeps opaque UIDs stable across revisions and separates people, orgs and trips",()=>{
  const trip=fixture();const uid=(t:MarineTrip,m:string)=>renderMarineBrief(t,m,"ics")!.match(/UID:([^\r]+)/)![1];
  const initial=uid(trip,"member1");trip.revision++;expect(uid(trip,"member1")).toBe(initial);
  expect(uid(trip,"member2")).not.toBe(initial);trip.organizationId="other";expect(uid(trip,"member1")).not.toBe(initial);
  trip.organizationId="PRIVATE_ORG";trip.id="other";expect(uid(trip,"member1")).not.toBe(initial);
 });
 it("produces nothing for closed tours or missing assignments",()=>{
  const trip=fixture();expect(renderMarineBrief(trip,"unknown","ics")).toBeNull();
  trip.status="cancelled";expect(renderMarineBrief(trip,"member1","email")).toBeNull();
 });
 it("authenticates, scopes the lookup to session, and sends private attachments",async()=>{
  const res=await GET(request("tripId=trip&brief=ics"));expect(res.status).toBe(200);
  expect(mocks.brief).toHaveBeenCalledWith("org","user","trip");
  expect(res.headers.get("cache-control")).toContain("no-store");expect(res.headers.get("content-disposition")).toContain(".ics");
  const email=await GET(request("tripId=trip&brief=email"));expect(email.headers.get("content-disposition")).toContain(".eml");
 });
 it.each(["brief=ics","tripId=%20x&brief=ics","tripId=x&brief=bad","tripId=x&brief=ics&brief=email","tripId=x&tripId=y&brief=ics","tripId=x&brief=email&userId=other"])("rejects malformed %s",async q=>{
  const res=await GET(request(q));expect(res.status).toBe(400);expect(res.headers.get("cache-control")).toContain("no-store");expect(mocks.brief).not.toHaveBeenCalled();
 });
 it("returns no document for unavailable identities and handles errors without disclosure",async()=>{
  mocks.brief.mockResolvedValue(null);expect((await GET(request("tripId=x&brief=email"))).status).toBe(404);
  mocks.session.mockResolvedValue({role:"other"});expect((await GET(request("tripId=x&brief=ics"))).status).toBe(403);
  mocks.session.mockRejectedValue(new Error("PRIVATE_ERROR"));const res=await GET(request("tripId=x&brief=ics"));expect(res.status).toBe(500);expect(await res.text()).not.toContain("PRIVATE_ERROR");
 });
});
