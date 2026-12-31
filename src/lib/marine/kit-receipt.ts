import { createHash } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { isValidSignature } from "@/server/inbox/webhook";
import { kitConfig } from "./kit-worker";
import { readSnapshot, withStore } from "./store";
import type { KitSender } from "./kit-channel";

export const requestPattern = /^Quiero recibir por WhatsApp el kit de agencias de La Bambola\. Código: [0-9a-f]{32}(?![\s\S])/;
const envelope = z.object({
  object:z.literal("whatsapp_business_account"),
  entry:z.array(z.object({changes:z.array(z.object({field:z.string(), value:z.object({
    metadata:z.object({phone_number_id:z.string()}).optional(),
    messages:z.array(z.unknown()).optional(),
  })}))})),
});
const message = z.object({
  type:z.literal("text"), id:z.string().regex(/^wamid\.[^\s]+$/),
  from:z.string().regex(/^[1-9]\d{7,14}$/), timestamp:z.string().regex(/^[1-9]\d{9}$/),
  text:z.object({body:z.string().regex(requestPattern)}),
});
type Receipts = Record<string,number>;
const scope = (s:KitSender) => "kit-receipts:"+s.organizationId;
const fresh = (ms:number, now:number) => ms > now-3600000 && ms <= now;
function digest(s:KitSender, id:string, from:string, text:string, ms:number) {
  return createHash("sha256").update(JSON.stringify([
    "kit-proof-v1",s.organizationId,s.accountId,s.phoneNumberId,s.businessPhone,id,from,text,ms,
  ])).digest("hex");
}

// The CRM may substitute the receipt time for a missing provider time.
// Authorize only exact facts from the signed wire message, never from that fallback.
export async function saveKitReceipts(raw:Uint8Array, signature:string|null) {
  const config=await kitConfig();
  if (!config || !isValidSignature(raw,signature,getEnv().META_APP_SECRET)) return;
  const parsed=envelope.safeParse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)));
  if (!parsed.success) return;
  const now=Date.now();
  const receipts:Receipts={};
  for (const entry of parsed.data.entry) for (const {field,value} of entry.changes) {
    if (field!=="messages" || value.metadata?.phone_number_id!==config.phoneNumberId) continue;
    for (const item of value.messages??[]) {
      const result=message.safeParse(item);
      if (!result.success) continue;
      const {id,from,text,timestamp}=result.data;
      const ms=Number(timestamp)*1000;
      if (fresh(ms,now)) receipts[digest(config,id,from,text.body,ms)]=ms;
    }
  }
  if (!Object.keys(receipts).length) return;
  await withStore(scope(config),():Receipts=>({}),async cache=>{
    Object.assign(cache,receipts);
    const ordered=Object.entries(cache).sort((a,b)=>b[1]-a[1]);
    for (const [i,[key,ms]] of ordered.entries()) if (i>=512 || !fresh(ms,now)) delete cache[key];
  });
}

export async function readKitVerifier(sender:KitSender) {
  const cache=await readSnapshot(scope(sender),():Receipts=>({}));
  return (id:string,from:string,text:string,ms:number) =>
    fresh(ms,Date.now()) && cache[digest(sender,id,from,text,ms)]===ms;
}
