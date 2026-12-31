import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readKitVerifier, saveKitReceipts } from "@/lib/marine/kit-receipt";

const sender={organizationId:"org-a",accountId:"account-a",phoneNumberId:"1234567",businessPhone:"584120000000"};
async function hasKitReceipt(s:typeof sender,id:string,from:string,text:string,ms:number) {
  return (await readKitVerifier(s))(id,from,text,ms);
}
const text="Quiero recibir por WhatsApp el kit de agencias de La Bambola. Código: "+"a".repeat(32);
const from="584121234567",id="wamid.synthetic";
const secret="synthetic";
let data:Record<string,number>;
vi.mock("@/lib/marine/kit-worker",()=>({kitConfig:async()=>sender}));
vi.mock("@/lib/env",()=>({getEnv:()=>({META_APP_SECRET:secret})}));
vi.mock("@/lib/marine/store",()=>({
  readSnapshot:async()=>data,
  withStore:async (_s:string,_i:unknown,write:(cache:typeof data)=>Promise<void>)=>write(data),
}));
const ms=Math.floor(Date.now()/1000)*1000-5000;
async function record(timestamp:unknown,number=sender.phoneNumberId,key=secret) {
  const raw=Buffer.from(JSON.stringify({object:"whatsapp_business_account",entry:[{changes:[
    {field:"messages",value:{metadata:{phone_number_id:number},messages:[
      {type:"text",id,from,timestamp,text:{body:text}},
    ]}},
  ]}]}));
  await saveKitReceipts(raw,"sha256="+createHmac("sha256",key).update(raw).digest("hex"));
}
beforeEach(()=>{data={};});
describe("signed kit receipts",()=>{
  it("requires the original provider time regardless of any recent CRM fallback",async()=>{
    for (const invalid of [undefined,null,"",false,"invalid",String(ms),String(ms/1000+120),String(ms/1000-3600)]) {
      await record(invalid);
      expect(data).toEqual({});
    }
  });
  it("requires the pinned sender and a valid signature",async()=>{
    await record(String(ms/1000),"7654321");
    await record(String(ms/1000),sender.phoneNumberId,"wrong");
    expect(data).toEqual({});
  });
  it("binds only the signed facts without storing the original text or phone",async()=>{
    await record(String(ms/1000));
    expect(await hasKitReceipt(sender,id,from,text,ms)).toBe(true);
    for(const s of [{...sender,organizationId:"other"},{...sender,accountId:"other"}])
      expect(await hasKitReceipt(s,id,from,text,ms)).toBe(false);
    expect(await hasKitReceipt(sender,id,"584128765432",text,ms)).toBe(false);
    expect(await hasKitReceipt(sender,id,from,text,ms+1000)).toBe(false);
    expect(await hasKitReceipt(sender,id+".other",from,text,ms)).toBe(false);
    expect(await hasKitReceipt(sender,id,from,text+" ",ms)).toBe(false);
    expect(JSON.stringify(data)).not.toContain(from);
    expect(JSON.stringify(data)).not.toContain(text);
  });
});
