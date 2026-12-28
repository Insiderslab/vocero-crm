import { describe, expect, it } from "vitest";
import { prepareTasks } from "@/components/marine/crew-tasks";
import type { CrewService, MarineTripView } from "@/lib/marine/types";

function fixture() {
  const item: CrewService = { id:"s1", label:"Paella", serviceKind:"paella", bookingId:"b", quantity:2,
    assignedMemberId:"m", assignedTo:"", status:"pending", createdAt:"2026-12-29" };
  const trip = {
    status:"planned", bookings:[{id:"b", status:"confirmed"}, {id:"w",status:"waitlist"}],
    services:[
      item, {...item, id:"s2", assignedMemberId:"n", quantity:6, status:"doing"},
      {...item, id:"legacy", assignedMemberId:null, assignedTo:"Cocina", serviceKind:undefined, bookingId:null},
      {...item, id:"s3", bookingId:"w"}, {...item,id:"s4", status:"done"}, {...item,id:"s5", status:"cancelled"},
      {...item, id:"float", assignedMemberId:"former", serviceKind:"float", bookingId:null, quantity:3},
    ]
  } as MarineTripView;
  return {trip, team:[{id:"m", name:"Cocina"},{id:"n", name:"Cocina"}],currentMemberId:"m"};
}

describe("preparación por tour",()=>{
  it("counts pending quantities, keeps free text separate and ignores closed bookings",()=>{
    const source=fixture();
    expect(prepareTasks(source)).toMatchObject({totals:{paella:8, float:3, attention:0},mine:1,missing:2});
    expect(prepareTasks(source).held.map(s=>s.id)).toEqual(["s3","s5"]);
    source.trip.bookings[0]!.status="cancelled";
    source.trip.services[0]!.status="cancelled";
    expect(prepareTasks(source).held.map(s=>s.id)).toContain("s1");
    expect(prepareTasks(source).totals.paella).toBe(0);
    source.trip.status="completed";
    expect(prepareTasks(source).open).toHaveLength(0);
  });
  it("never matches names or former members, separates completed work",()=>{
    const source=fixture();
    expect(prepareTasks(source,"Mis tareas").open.map(r=>r.s.id)).toEqual(["s1"]);
    expect(prepareTasks(source,"Mis tareas").done.map(r=>r.s.id)).toEqual(["s4"]);
    expect(prepareTasks(source,"Sin asignar").open.map(r=>r.s.id)).toEqual(["legacy","float"]);
    expect(prepareTasks({...source,currentMemberId:null},"Mis tareas").open).toHaveLength(0);
  });
});
