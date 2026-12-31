import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getWorkspaceProfile } from "@/lib/workspace/profile";
import { kitWorkerFile, readSwitches } from "./store";

const secret = z.string().regex(/^[0-9a-f]{64}$/);
const worker = z.object({
  enabled:z.literal(true),
  organizationId:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  accountId:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  businessPhone:z.string().regex(/^[1-9]\d{7,14}$/),
  phoneNumberId:z.string().regex(/^\d{6,32}$/),
  tokenHash:secret,
  codeKey:secret,
}).strict();
export type KitWorker = z.infer<typeof worker>;

export async function kitConfig(org?:string):Promise<KitWorker|null> {
  try {
    if(getWorkspaceProfile() !== "marine") return null;
    const c=worker.parse(await kitWorkerFile());
    if((org && org!==c.organizationId) || c.codeKey===c.tokenHash ||
       c.tokenHash===(await readSwitches()).token) return null;
    return c;
  } catch { return null; }
}

export function kitTokenValid(config:KitWorker|null,auth:string|null) {
  const token=/^Bearer ([\w-]{43})$/.exec(auth??"")?.[1];
  return !!token && !!config && timingSafeEqual(
    createHash("sha256").update(token).digest(),Buffer.from(config.tokenHash,"hex")
  );
}

// Only an approved invitation sees this request. It cannot grant access to the invite.
export function kitRequest(config:KitWorker,agencyId:string,generation:string,url:string,revision:string) {
  const code=createHmac("sha256",Buffer.from(config.codeKey,"hex"))
    .update(JSON.stringify(["kit-v1",config.organizationId,config.accountId,config.phoneNumberId,
      config.businessPhone,agencyId,generation,url,revision]))
    .digest("hex").slice(0,32);
  return "Quiero recibir por WhatsApp el kit de agencias de La Bambola. Código: "+code;
}
