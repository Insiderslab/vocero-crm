import { kitConfig, kitTokenValid } from "@/lib/marine/kit-worker";
import { createHash, timingSafeEqual } from "node:crypto";
import { currentActor, readSwitches, StoreBusy } from "@/lib/marine/store";
import { getAgencias, postAgencias, publicAlianza, runKitTick } from "@/lib/marine/alianzas";
import { getTurnos, postTurnos, readCalendar, pulse, WORKER_SCRIPT } from "@/lib/marine/turnos";
import { NextRequest } from "next/server";
import { requireSession, UnauthorizedError } from "@/lib/auth/session";
import { readBoundedJson } from "@/server/marine/http";
import { getEnv } from "@/lib/env";
import { renderMarineBrief } from "@/lib/marine/brief";
import { parseMarineCommand } from "@/lib/marine/validation";
import { executeMarine, readMarine, readMemberBrief, MarineError } from "@/server/marine/repository";

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
function reply(body:unknown,status=200){return Response.json(body,{status,headers});}
function errorResponse(e:unknown){if(e instanceof StoreBusy)return reply({error:{code:"busy",message:"Actualización en curso. Vuelve a intentar."}},409);if(e instanceof UnauthorizedError)return reply({error:{status:401,code:"unauthorized",message:"No autenticado."}},401);if(e instanceof MarineError)return reply({error:{status:e.status,code:e.code,message:e.message}},e.status);if(e instanceof SyntaxError)return reply({error:{status:422,code:"invalid_json",message:"El body debe ser JSON válido."}},422);if((e as {code?:string})?.code==="23505")return reply({error:{status:409,code:"conflict",message:"La solicitud ya fue procesada."}},409);console.error("[marine] operation failed");return reply({error:{status:500,code:"internal",message:"No se pudo completar la operación."}},500);}
function section(req:NextRequest) {
  const params = req.nextUrl.searchParams;
  const keys = [...params.keys()];
  const name = keys.find(k => ["turnos","agencias","calendar","agenda","alianza","worker","pulse","kitTick"].includes(k));
  if (!name) return null;
  if (keys.length !== 1 || (name !== "calendar" && params.get(name) !== "1"))
    throw new MarineError(400,"invalid_query","Consulta no válida.");
  return name;
}

async function actor(area:string) {
  const session = await requireSession();
  const who = await currentActor(session.organizationId,session.userId);
  if (!who || who.role !== session.role || (area === "agencias" && who.role === "member"))
    throw new MarineError(403,"forbidden","Acceso denegado.");
  return who;
}

async function specialGet(req:NextRequest,area:string) {
  if (area === "worker") {
    return new Response(WORKER_SCRIPT,{headers:{...headers,"Content-Type":"text/javascript; charset=utf-8",
      "Service-Worker-Allowed":"/api/marine","X-Content-Type-Options":"nosniff"}});
  }
  // Legacy query credentials can leak to proxy error logs. Never interpret them.
  if (area === "calendar") return new Response(null,{status:404,headers});
  if (area === "alianza") return reply({},405);
  if (area === "agenda") {
    const base = new URL(getEnv().APP_BASE_URL);
    if ((base.protocol !== "https:" && !["127.0.0.1","localhost","[::1]"].includes(base.hostname))
      || ["cross-site","same-site"].includes(req.headers.get("sec-fetch-site") ?? ""))
      return new Response(null,{status:403,headers});
    // Exact canonical encoding of turnos: + 43 ASCII base64url characters.
    const wire = /^Basic ([a-zA-Z0-9+/]{67}=)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const value = wire ? Buffer.from(wire,"base64") : null;
    const pass = value && value.toString("base64") === wire
      ? /^turnos:([A-Za-z0-9_-]{43})$/.exec(value.toString("utf8"))?.[1] : null;
    const content = pass ? await readCalendar(pass) : null;
    return content ? new Response(content,{headers:{...headers,"Content-Type":"text/calendar; charset=utf-8",
      "X-Content-Type-Options":"nosniff","Vary":"Authorization"}}) : new Response(null,{status:401,headers:{
      ...headers,"WWW-Authenticate":'Basic realm="La Bambola Turnos", charset="UTF-8"',"Vary":"Authorization"}});
  }
  if (area === "pulse" || area === "kitTick") return reply({},405);
  const who = await actor(area);
  return reply(area === "turnos" ? await getTurnos(who) : await getAgencias(who));
}

async function specialPost(req:NextRequest,area:string) {
  if (area === "calendar" || area === "agenda" || area === "worker") return reply({},405);
  if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    return reply({},415);
  if (area === "kitTick") {
    const config=await kitConfig();
    if (!config || req.headers.has("origin") || !kitTokenValid(config,req.headers.get("authorization")))
      return reply({},401);
    const body=await readBoundedJson(req,32);
    if (!body || typeof body!=="object" || Array.isArray(body) || Object.keys(body).length)
      return reply({},400);
    return reply(await runKitTick(config));
  }
  if (area === "pulse") {
    const {token} = await readSwitches();
    const match = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.get("authorization") ?? "");
    if (!token || !match || req.headers.has("origin") || !timingSafeEqual(
      createHash("sha256").update(match[1]!).digest(), Buffer.from(token,"hex"))) return reply({},401);
    return reply(await pulse(await readBoundedJson(req,1024)));
  }
  if (req.headers.get("origin") !== new URL(getEnv().APP_BASE_URL).origin)
    throw new MarineError(403,"origin_mismatch","Origen no permitido.");
  if (area === "alianza") return reply(await publicAlianza(await readBoundedJson(req,4096)));
  const who = await actor(area);
  const payload = await readBoundedJson(req);
  return reply(area === "turnos" ? await postTurnos(who,payload) : await postAgencias(who,payload));
}

export async function GET(req:NextRequest){
 try {
  const area=section(req); if(area) return await specialGet(req,area);
  const s=await requireSession();
  if(!["owner","admin","member"].includes(s.role))return reply({error:{status:403,code:"forbidden",message:"Rol no permitido."}},403);
  const params=req.nextUrl.searchParams;
  if(params.has("brief")){
   const ids=params.getAll("tripId"), formats=params.getAll("brief");
   if([...params.keys()].some(k=>k!=="tripId"&&k!=="brief")||ids.length!==1||formats.length!==1||!/^[A-Za-z0-9_-]{1,100}$/.test(ids[0]??"")||!["ics","email"].includes(formats[0]!))
    return reply({error:{status:400,code:"invalid_input",message:"Parámetros de exportación inválidos."}},400);
   const result=await readMemberBrief(s.organizationId,s.userId,ids[0]!);
   const format=formats[0] as "ics"|"email";
   const content=result&&renderMarineBrief(result.trip,result.memberId,format);
   if(!content)return reply({error:{status:404,code:"not_found",message:"No hay tareas personales disponibles."}},404);
   return new Response(content,{headers:{...headers,"Content-Type":format==="ics"?"text/calendar; charset=utf-8":"message/rfc822","Content-Disposition":`attachment; filename="tareas-personales.${format==="ics"?"ics":"eml"}"`,"X-Content-Type-Options":"nosniff"}});
  }
  const id=params.get("tripId")||undefined;
  return reply(await readMarine(s.organizationId,s.role as "owner"|"admin"|"member",id,s.userId));
 }catch(e){return errorResponse(e);}
}
export async function POST(req:NextRequest){try{const area=section(req); if(area) return await specialPost(req,area);
const s=await requireSession();if(!["owner","admin","member"].includes(s.role))return reply({error:{status:403,code:"forbidden",message:"Rol no permitido."}},403);const origin=req.headers.get("origin");if(origin&&origin!==new URL(getEnv().APP_BASE_URL).origin)return reply({error:{status:403,code:"origin_mismatch",message:"Origen no permitido."}},403);const raw=await readBoundedJson(req);const parsed=parseMarineCommand(raw);if(!parsed.success)return reply({error:{status:422,code:"invalid_input",message:"Revisa los datos enviados."}},422);return reply(await executeMarine(s.organizationId,s.userId,s.role as "owner"|"admin"|"member",parsed.data));}catch(e){return errorResponse(e);}}
