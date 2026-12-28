import { NextRequest } from "next/server";
import { requireSession, UnauthorizedError } from "@/lib/auth/session";
import { readBoundedJson } from "@/server/marine/http";
import { getEnv } from "@/lib/env";
import { renderMarineBrief } from "@/lib/marine/brief";
import { parseMarineCommand } from "@/lib/marine/validation";
import { executeMarine, readMarine, readMemberBrief, MarineError } from "@/server/marine/repository";

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"};
function reply(body:unknown,status=200){return Response.json(body,{status,headers});}
function errorResponse(e:unknown){if(e instanceof UnauthorizedError)return reply({error:{status:401,code:"unauthorized",message:"No autenticado."}},401);if(e instanceof MarineError)return reply({error:{status:e.status,code:e.code,message:e.message}},e.status);if(e instanceof SyntaxError)return reply({error:{status:422,code:"invalid_json",message:"El body debe ser JSON válido."}},422);if((e as {code?:string})?.code==="23505")return reply({error:{status:409,code:"conflict",message:"La solicitud ya fue procesada."}},409);console.error("[marine] operation failed");return reply({error:{status:500,code:"internal",message:"No se pudo completar la operación."}},500);}
export async function GET(req:NextRequest){
 try {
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
export async function POST(req:NextRequest){try{const s=await requireSession();if(!["owner","admin","member"].includes(s.role))return reply({error:{status:403,code:"forbidden",message:"Rol no permitido."}},403);const origin=req.headers.get("origin");if(origin&&origin!==new URL(getEnv().APP_BASE_URL).origin)return reply({error:{status:403,code:"origin_mismatch",message:"Origen no permitido."}},403);const raw=await readBoundedJson(req);const parsed=parseMarineCommand(raw);if(!parsed.success)return reply({error:{status:422,code:"invalid_input",message:"Revisa los datos enviados."}},422);return reply(await executeMarine(s.organizationId,s.userId,s.role as "owner"|"admin"|"member",parsed.data));}catch(e){return errorResponse(e);}}
