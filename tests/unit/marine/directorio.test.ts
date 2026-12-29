import { beforeEach, describe, expect, it, vi } from "vitest";
import { readDirectory } from "@/lib/marine/directorio";

const files = vi.hoisted(() => new Map<string,unknown>());
vi.mock("@/lib/marine/store", () => ({
  directoryFile: async (name:string) => files.get(name),
}));
const make = (i:number) => ({name:"Viajes "+i, host:"agencia"+i+".example", state:i===23?"Falcón":"Miranda",
  municipality:"Ejemplo", instagram:"demo"+i});
const rows = Array.from({length:51},(_,i)=>make(i));
const now = new Date().toISOString();
beforeEach(()=>{
  files.clear();
  files.set("avavit.json",{refreshedAt:now,rows});
  files.set("status.json",{attemptedAt:now,failed:false});
});

describe("Directorio AVAVIT",()=>{
  it("prioritizes Falcón, stable source keys and collapses duplicates",async()=>{
    files.set("avavit.json",{refreshedAt:now,rows:[...rows,{...make(55),name:"VIAJES 23"}]});
    const result = await readDirectory();
    expect(result.stale).toBe(false);
    expect(result.rows).toHaveLength(51);
    expect(result.rows[0]).toMatchObject({name:"Viajes 23",score:105});
    expect((await readDirectory()).rows[0]?.key).toEqual(result.rows[0]?.key);
  });
  it("keeps last catalog visible when refresh fails, indicates age",async()=>{
    files.set("avavit.json",{refreshedAt:"2025-01-01T00:00:00Z",rows});
    files.set("status.json",{attemptedAt:now,failed:true});
    const result = await readDirectory();
    expect(result).toMatchObject({stale:true,failed:true});
    expect(result.rows).toHaveLength(51);
  });
  it("rejects unexpected fields and missing snapshot",async()=>{
    files.set("avavit.json",{refreshedAt:now,rows:[...rows,{...make(55),extra:"not published"}]});
    expect(await readDirectory()).toMatchObject({rows:[],stale:true,failed:true});
    files.clear();
    expect(await readDirectory()).toMatchObject({rows:[],stale:true,failed:true});
  });
});
