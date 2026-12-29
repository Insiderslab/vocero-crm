import { beforeEach,describe,expect,it,vi } from "vitest";
import type { Actor } from "@/lib/marine/store";
import {getAgencias,postAgencias,publicAlianza,TERMS_VERSION} from "@/lib/marine/alianzas";

const mock=vi.hoisted(()=>({
 states:new Map<string,unknown>(),actors:new Map<string,Actor>(),
 directory:{refreshedAt:"2026-12-29",attemptedAt:"2026-12-29",failed:false,stale:false,rows:[
  {key:"a".repeat(64),name:"Agencia Azul",state:"Falcón",municipality:"Morrocoy",host:"azul.example.org",instagram:"azul",score:105}
 ]}
}));
vi.mock("@/lib/marine/store",()=>({
 currentActor:async(org:string,user:string)=>mock.actors.get(org+":"+user)??null,
 readSnapshot:async<T>(scope:string,initial:()=>T)=>structuredClone((mock.states.get(scope) as T|undefined)??initial()),
 withStore:async<T,R>(scope:string,initial:()=>T,fn:(s:T)=>Promise<R>)=>{
  const data=structuredClone((mock.states.get(scope) as T|undefined)??initial());
  const result=await fn(data);mock.states.set(scope,data);return result;
 }
}));
vi.mock("@/lib/marine/directorio",()=>({readDirectory:async()=>structuredClone(mock.directory)}));
vi.mock("@/lib/env",()=>({getEnv:()=>({ENCRYPTION_KEY:Buffer.alloc(32,7).toString("base64"),APP_BASE_URL:"https://example.org"})}));
vi.mock("@/lib/db",()=>({
 getDb:()=>({}),
 getSql:()=>async()=>[]
}));
const owner:Actor={organizationId:"org-a",userId:"user",memberId:"member-a",role:"owner"};
const other:Actor={organizationId:"org-b",userId:"user",memberId:"member-b",role:"admin"};
const crew:Actor={organizationId:"org-a",userId:"crew",memberId:"crew-a",role:"member"};
const post=(version:number,action:string,values:Record<string,unknown>={},actor=owner)=>postAgencias(actor,{organizationId:actor.organizationId,version,action,...values});
const token=(url:string)=>new URL(url).hash.slice("#alianza=".length);
async function contacted() {
 let v=await post(0,"avavit",{key:"a".repeat(64)});
 const id=v.rows[0]!.id;
 v=await post(v.version,"qualify",{id,name:"Agencia Azul",morrocoy:true,b2b:true,fullDay:false,reason:"Opera en Morrocoy"});
 v=await post(v.version,"contact",{id,next:"2027-01-05"});
 return {v,id};
}
beforeEach(()=>{
 mock.states.clear();mock.actors.clear();
 for(const a of [owner,other,crew])mock.actors.set(a.organizationId+":"+a.userId,a);
 mock.directory.stale=false;
});
describe("alianzas",()=>{
 it("denies crew, stale membership and cross-org commands",async()=>{
  await expect(getAgencias(crew)).rejects.toMatchObject({status:403});
  await expect(getAgencias({...owner,memberId:"member-b"})).rejects.toMatchObject({status:403});
  await expect(postAgencias(owner,{organizationId:"org-b",version:0,action:"scan"})).rejects.toMatchObject({status:403});
  mock.actors.delete("org-a:user");await expect(getAgencias(owner)).rejects.toMatchObject({status:403});
 });
 it("filters directory, rejects stale import and excludes aliases permanently",async()=>{
  mock.directory.stale=true;
  await expect(post(0,"avavit",{key:"a".repeat(64)})).rejects.toMatchObject({code:"directory_stale"});
  mock.directory.stale=false;
  let v=await post(0,"avavit",{key:"a".repeat(64)});
  const id=v.rows[0]!.id;
  expect(v.directory.rows).toHaveLength(0);
  expect(v.rows[0]).not.toHaveProperty("aliases");
  v=await post(v.version,"qualify",{id,name:"Azul Tours",morrocoy:true,b2b:false,fullDay:false,reason:"Revisar"});
  v=await post(v.version,"exclude",{id});
  await expect(post(v.version,"avavit",{key:"a".repeat(64)})).rejects.toMatchObject({code:"duplicate"});
  expect((await getAgencias(other)).rows).toHaveLength(0);
  await expect(post(0,"exclude",{id},other)).rejects.toMatchObject({code:"not_found"});
 });
 it("rotates invitations, records explicit acceptance and unlocks only after approval",async()=>{
  const initial=await contacted();
  const id=initial.id; let v: typeof initial.v | Awaited<ReturnType<typeof getAgencias>> = initial.v;
  const first=await post(v.version,"invite",{id});
  const old=token(first.invitationUrl!);
  expect((await publicAlianza({action:"view",token:old}))).toMatchObject({stage:"contacted",termsVersion:TERMS_VERSION});
  expect(await publicAlianza({action:"view",token:old})).not.toHaveProperty("kit");
  await expect(post(first.version,"accept",{id})).rejects.toMatchObject({code:"invalid_stage"});
  const rotated=await post(first.version,"invite",{id}), current=token(rotated.invitationUrl!);
  await expect(publicAlianza({action:"view",token:old})).rejects.toMatchObject({status:404});
  await expect(publicAlianza({action:"accept",token:current,termsVersion:"old"})).rejects.toMatchObject({status:409});
  expect(await publicAlianza({action:"accept",token:current,termsVersion:TERMS_VERSION})).toMatchObject({stage:"accepted"});
  expect(await publicAlianza({action:"accept",token:current,termsVersion:TERMS_VERSION})).toMatchObject({stage:"accepted"});
  v=await getAgencias(owner);
  await expect(post(rotated.version,"approve",{id})).rejects.toMatchObject({code:"version_conflict"});
  const approved=await post(v.version,"approve",{id});
  expect(await publicAlianza({action:"view",token:current})).toMatchObject({stage:"approved",referral:expect.any(String),kit:expect.any(Object)});
  await expect(post(approved.version,"kit",{id,url:"https://drive.google.com.evil.example/drive/folders/abcdefghijklmnop",confirmed:true})).rejects.toMatchObject({code:"invalid_url"});
  await post(approved.version,"kit",{id,url:"https://drive.google.com/drive/folders/abcdefghijklmnop",confirmed:true});
  expect(await publicAlianza({action:"view",token:current})).toMatchObject({kitUrl:"https://drive.google.com/drive/folders/abcdefghijklmnop"});
 });
 it("preserves evidence on reissue and invalidates on exclusion",async()=>{
  const initial=await contacted();
  const id=initial.id; let v: typeof initial.v | Awaited<ReturnType<typeof getAgencias>> = initial.v;
  const inv=await post(v.version,"invite",{id});
  await publicAlianza({action:"accept",token:token(inv.invitationUrl!),termsVersion:TERMS_VERSION});
  v=await getAgencias(owner);
  const approved=await post(v.version,"approve",{id});
  const replacement=await post(approved.version,"invite",{id});
  expect(await publicAlianza({action:"view",token:token(replacement.invitationUrl!)})).toMatchObject({stage:"approved"});
  await post(replacement.version,"exclude",{id});
  await expect(publicAlianza({action:"view",token:token(replacement.invitationUrl!)})).rejects.toMatchObject({status:404});
 });
 it("declines once, forbids replay and permits manual-only legacy approval",async()=>{
  const {v,id}=await contacted();
  const inv=await post(v.version,"invite",{id});
  expect(await publicAlianza({action:"decline",token:token(inv.invitationUrl!)})).toMatchObject({stage:"declined"});
  await expect(publicAlianza({action:"decline",token:token(inv.invitationUrl!)})).rejects.toMatchObject({status:404});
  let legacy=await post(0,"import",{urls:"https://example.org"},other);
  const lid=legacy.rows[0]!.id;
  legacy=await post(legacy.version,"qualify",{id:lid,name:"Demo",morrocoy:false,b2b:false,fullDay:false,reason:"Revisar"},other);
  legacy=await post(legacy.version,"contact",{id:lid,next:"2027-01-05"},other);
  legacy=await post(legacy.version,"accept",{id:lid},other);
  legacy=await post(legacy.version,"approve",{id:lid},other);
  await expect(post(legacy.version,"invite",{id:lid},other)).rejects.toMatchObject({code:"invalid_stage"});
 });
 it("rejects malformed, expired and invalid dates",async()=>{
  await expect(publicAlianza({action:"view",token:"x".repeat(30)})).rejects.toMatchObject({status:404});
  const {v,id}=await contacted();
  await expect(post(v.version,"followup",{id,next:"2027-02-31"})).rejects.toMatchObject({code:"invalid_date"});
  const inv=await post(v.version,"invite",{id});
  const now=vi.spyOn(Date,"now").mockReturnValue(Date.now()+31*86400000);
  try{await expect(publicAlianza({action:"view",token:token(inv.invitationUrl!)})).rejects.toMatchObject({status:404});}
  finally{now.mockRestore();}
 });
});
