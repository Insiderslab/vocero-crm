import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAgencias, postAgencias, publicAlianza, runKitTick, TERMS_VERSION } from "@/lib/marine/alianzas";
import { kitConfig,kitTokenValid } from "@/lib/marine/kit-worker";
const actor={organizationId:"org-a",userId:"director",memberId:"member-a",role:"owner"};
const token="a".repeat(43);
const config={enabled:true as const,organizationId:"org-a",accountId:"account-a",phoneNumberId:"1234567",
 businessPhone:"584120000000",tokenHash:createHash("sha256").update(token).digest("hex"),codeKey:"1".repeat(64)};
const mock=vi.hoisted(()=>({
 config:null as unknown,state:new Map<string,unknown>(),messages:[] as string[],
 send:vi.fn(),find:vi.fn(),beforeSend:vi.fn(),locked:false,push:null as string|null
}));
vi.mock("@/lib/marine/store",()=>({
 currentActor:async()=>actor,
 kitWorkerFile:async()=>mock.config,
 readSwitches:async()=>({token:mock.push}),
 readSnapshot:async<T>(scope:string,init:()=>T)=>structuredClone(mock.state.get(scope)??init()),
 withStore:async<T,R>(scope:string,init:()=>T,fn:(v:T)=>Promise<R>)=>{
  if(mock.locked) throw Error("busy");
  mock.locked=true;
  try {
   const value=structuredClone((mock.state.get(scope) as T|undefined)??init());
   const result=await fn(value);
   mock.state.set(scope,value);
   if(JSON.stringify(value).includes('"reserved"')) mock.beforeSend();
   return result;
  }finally{mock.locked=false;}
 }
}));
vi.mock("@/lib/marine/kit-channel",()=>({
 recentKitRequests:async()=>mock.messages,findKitRecipient:mock.find,sendKitReply:mock.send
}));
vi.mock("@/lib/marine/directorio",()=>({readDirectory:async()=>({rows:[]})}));
vi.mock("@/lib/workspace/profile",()=>({getWorkspaceProfile:()=>"marine"}));
vi.mock("@/lib/db",()=>({getDb:()=>({}),getSql:()=>async()=>[]}));
vi.mock("@/lib/env",()=>({getEnv:()=>({ENCRYPTION_KEY:Buffer.alloc(32,7).toString("base64"),APP_BASE_URL:"https://example.test"})}));
const drive="https://drive.google.com/drive/folders/abcdefghijklmn";
async function post(action:string,data:Record<string,unknown>={}) {
 const {version}=await getAgencias(actor);
 return postAgencias(actor,{organizationId:actor.organizationId,version,action,...data});
}
async function approved(){
 const result=await post("import",{urls:"https://turismo-prueba.example.org"});
 const id=result.rows[0]!.id;
 await post("qualify",{id,name:"Tour de prueba",reason:"Ejemplo",morrocoy:true,fullDay:true,b2b:true});
 await post("contact",{id,next:"2027-01-03"});
 const invitation=await post("invite",{id});
 const secret=new URL(invitation.invitationUrl!).hash.slice("#alianza=".length);
 const view=()=>publicAlianza({action:"view",token:secret}) as Promise<{kitUrl?:string;whatsappUrl?:string}>;
 await post("defaultKit",{url:drive,confirmed:true});
 expect(await view()).not.toHaveProperty("kitUrl");
 await publicAlianza({action:"accept",termsVersion:TERMS_VERSION,token:secret});
 expect(await view()).not.toHaveProperty("whatsappUrl");
 await post("approve",{id});
 const link=new URL((await view()).whatsappUrl!);
 expect(link.pathname).toBe("/"+config.businessPhone);
 expect(link.href).not.toContain(secret);
 mock.messages=[link.searchParams.get("text")!];
 return {id,view};
}
beforeEach(()=>{
 mock.state.clear();mock.config=config;mock.push=null;mock.messages=[];
 mock.find.mockReset().mockResolvedValue({phone:"584120000001",messageId:"wamid.synthetic"});
 mock.send.mockReset().mockResolvedValue("accepted");mock.beforeSend.mockReset();
});
describe("one-shot approved kit",()=>{
 it("binds a private worker to one tenant and a separate credential",async()=>{
  expect(await kitConfig("other")).toBeNull();
  expect(kitTokenValid(await kitConfig("org-a"),"Bearer "+token)).toBe(true);
  expect(kitTokenValid(config,"Bearer "+"b".repeat(43))).toBe(false);
  mock.push=config.tokenHash;
  expect(await kitConfig()).toBeNull();
  mock.config=null;
  expect(await kitConfig()).toBeNull();
 });
 it("requires review and only publishes valid effective folders",async()=>{
  await expect(post("defaultKit",{url:drive})).rejects.toMatchObject({status:422});
  await expect(post("defaultKit",{url:drive.replace(".com",".com.evil.test"),confirmed:true})).rejects.toMatchObject({status:422});
  const {id,view}=await approved();
  expect((await view()).kitUrl).toBe(drive);
  await post("kit",{id,url:drive+"X",confirmed:true});
  expect((await view()).kitUrl).toBe(drive+"X");
  await post("removeKit",{id});
  expect((await view()).kitUrl).toBe(drive);
  expect((await runKitTick(config)).status).toBe("idle");
  await post("removeDefaultKit");
  expect((await view()).whatsappUrl).toBeUndefined();
  expect(mock.send).not.toHaveBeenCalled();
 });
 it("never sends without a request or after exclusion",async()=>{
  const {id}=await approved();
  mock.find.mockResolvedValue(null);
  expect(await runKitTick(config)).toEqual({status:"idle"});
  await post("exclude",{id});
  expect(await runKitTick(config)).toEqual({status:"idle"});
  expect(mock.send).not.toHaveBeenCalled();
 });
 it("reserves before transport and only one concurrent worker can send",async()=>{
  const {view}=await approved();
  mock.send.mockImplementation(async()=>{
   expect(JSON.stringify(mock.state.get("agencias:org-a"))).toContain('"reserved"');
   return "accepted";
  });
  const result=await Promise.allSettled([runKitTick(config),runKitTick(config)]);
  expect(result.some(x=>x.status==="fulfilled"&&x.value.status==="accepted")).toBe(true);
  expect(mock.send).toHaveBeenCalledTimes(1);
  expect((await view()).whatsappUrl).toBeUndefined();
  expect((await runKitTick(config)).status).toBe("idle");
  expect(JSON.stringify(await getAgencias(actor))).not.toContain(config.codeKey);
 });
 it("stops if disabled between reservation and dispatch",async()=>{
  await approved();
  mock.beforeSend.mockImplementation(()=>{mock.config=null;});
  expect(await runKitTick(config)).toEqual({status:"suppressed"});
  expect(mock.send).not.toHaveBeenCalled();
 });
 it("never retries an uncertain outcome",async()=>{
  await approved();
  mock.send.mockRejectedValue(new Error("network timeout"));
  expect(await runKitTick(config)).toEqual({status:"uncertain"});
  expect(await runKitTick(config)).toEqual({status:"idle"});
  expect(mock.send).toHaveBeenCalledTimes(1);
 });
});
