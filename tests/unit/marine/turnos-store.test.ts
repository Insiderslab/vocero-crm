import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readSwitches, StoreBusy, withStore } from "@/lib/marine/store";

const settings = vi.hoisted(() => ({ dir:"", locked:false, key:"" }));
vi.mock("@/lib/env",()=>({ getEnv:()=>({MEDIA_DIR:settings.dir,ENCRYPTION_KEY:settings.key}) }));
vi.mock("@/lib/db",()=>({ getSql:()=>({ begin:(fn:(sql:()=>Promise<unknown[]>)=>Promise<unknown>)=>
  fn(async()=>[{acquired:!settings.locked}]) }) }));

const empty=()=>({row:""});
describe("private turnos state",()=>{
  beforeEach(async()=>{
    settings.dir=await mkdtemp(join(tmpdir(),"turnos-state-"));
    settings.key=randomBytes(32).toString("base64");
    settings.locked=false;
  });
  afterEach(async()=>{
    if(settings.dir.startsWith(join(tmpdir(),"turnos-state-"))) await rm(settings.dir,{recursive:true});
  });
  it("binds ciphertext to its purpose and rejects swapping records",async()=>{
    await withStore("orgA",empty,async d=>{d.row="never visible";});
    const dir=join(settings.dir,".turnos");
    const a=(await readdir(dir))[0]!;
    const secret=await readFile(join(dir,a),"utf8");
    expect(secret).not.toContain("never visible");
    await withStore("orgB",empty,async d=>{d.row="test";});
    const b=(await readdir(dir)).find(f=>f!==a)!;
    await writeFile(join(dir,b),secret);
    await expect(withStore("orgB",empty,async d=>d.row)).rejects.toThrow("Wrong state scope");
    expect(await withStore("orgA",empty,async d=>d.row)).toBe("never visible");
  });
  it("refuses lock contention and never persists a failed mutation",async()=>{
    settings.locked=true;
    await expect(withStore("A",empty,async d=>d.row)).rejects.toBeInstanceOf(StoreBusy);
    settings.locked=false;
    await expect(withStore("A",empty,async d=>{d.row="bad";throw Error("cancel");})).rejects.toThrow("cancel");
    expect(await withStore("A",empty,async d=>d.row)).toBe("");
  });
  it("leaves both optional services disabled when unconfigured",async()=>{
    expect(await readSwitches()).toEqual({calendar:false,publicKey:null,token:null});
  });
});
