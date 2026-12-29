import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb, getSql } from "@/lib/db";
import { contact } from "@/lib/db/schema";
import { scoped } from "@/lib/db/tenant";
import { MarineError } from "@/server/marine/repository";
import { ingestAgencies, prospectDraft, type Prospect } from "./agencies";
import { currentActor, withStore, type Actor } from "./store";

type Stage = "new" | "contacted" | "accepted" | "approved" | "excluded";
type Agency = Prospect & { id: string; source: "CRM" | "Reserva" | "URL"; stage: Stage; next: string; updatedAt: string; kitUrl: string; aliases: string[] };
type State = { schemaVersion: 1; version: number; rows: Agency[] };
const initial = (): State => ({ schemaVersion: 1, version: 0, rows: [] });
const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Match known names as well as domains, even after an operator renames an agency.
function matches(row:Agency,name:string,host="") {
  const keys=(value:string,domain:string) => [value,domain,domain.split(".")[0]??""]
    .map(x=>normalize(x).replaceAll(" ","")).filter(Boolean);
  const known=new Set([...keys(row.name,row.host), ...row.aliases.map(a=>a.replaceAll(" ",""))]);
  return keys(name,host).some(k=>known.has(k));
}
const business = /\b(agencia|agencias|agency|travel|tour|tours|turismo|turistica|turistico|operador|operator|excursiones)\b/;
function fail(status: number, code: string, message: string): never { throw new MarineError(status, code, message); }

async function authorize(s: Actor) {
  if (!s.organizationId || !s.userId || !s.memberId) fail(403, "forbidden", "Acceso denegado.");
  const fresh = await currentActor(s.organizationId, s.userId);
  if (!fresh || fresh.memberId !== s.memberId || !["owner", "admin"].includes(fresh.role))
    fail(403, "forbidden", "Solo dirección puede gestionar alianzas.");
}

function rank(row: Agency) {
  return Number(row.morrocoy) * 4 + Number(row.b2b) * 2 + Number(row.fullDay);
}
function present(state: State) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Caracas" }).format(new Date());
  const urgency = (r: Agency) => r.stage === "excluded" ? 5 : r.stage === "contacted" && r.next <= today ? 0 : r.stage === "accepted" ? 1 : r.stage === "approved" && !r.kitUrl ? 2 : r.stage === "new" && !!r.reason ? 3 : 4;
  if (state.schemaVersion !== 1) fail(409, "state_version", "Versión de datos no compatible.");
  return { version: state.version, rows: state.rows.map(r => ({
    ...r, score: rank(r),
    nextAction: r.stage === "excluded" ? "Excluida" : r.stage === "approved" ? (r.kitUrl ? "Revisar borrador del kit" : "Añadir enlace público del kit") :
      r.stage === "accepted" ? "Revisar y aprobar" : r.stage === "contacted" ? (r.next < today ? "Seguimiento vencido" : r.next === today ? "Dar seguimiento hoy" : "Dar seguimiento") :
      r.reason ? "Preparar contacto" : "Calificar candidato",
    draft: r.stage === "excluded" ? "" : r.stage === "contacted"
      ? `Hola, equipo de ${r.name}. ¿Pudieron revisar nuestra propuesta de colaboración para experiencias en catamarán en Morrocoy? Quedamos atentos a sus comentarios.`
      : r.stage === "approved" && r.kitUrl
        ? `Hola, equipo de ${r.name}. Gracias por confirmar su interés. Les compartimos el material de presentación para su revisión: ${r.kitUrl}. Quedamos atentos a sus preguntas.`
        : r.stage === "new" && r.reason ? prospectDraft(r) : "",
  })).sort((a,b) => urgency(a) - urgency(b) || b.score-a.score || a.name.localeCompare(b.name, "es")) };
}
const textField = z.string().trim().min(1).max(160);
const base = { version: z.number().int().nonnegative() };
const id = z.string().uuid();
const command = z.discriminatedUnion("action", [
  z.object({ ...base, action: z.literal("scan") }).strict(),
  z.object({ ...base, action: z.literal("import"), urls: z.string().min(1).max(12000) }).strict(),
  z.object({ ...base, action: z.literal("qualify"), id, name: textField, morrocoy: z.boolean(), b2b: z.boolean(), fullDay: z.boolean(), reason: textField }).strict(),
  z.object({ ...base, action: z.literal("contact"), id, next: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
  z.object({ ...base, action: z.literal("followup"), id, next: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(),
  z.object({ ...base, action: z.literal("accept"), id }).strict(),
  z.object({ ...base, action: z.literal("approve"), id }).strict(),
  z.object({ ...base, action: z.literal("exclude"), id }).strict(),
  z.object({ ...base, action: z.literal("kit"), id, url: z.string().max(512), confirmed: z.literal(true) }).strict(),
]);

async function discover(org: string): Promise<{ name: string; source: "CRM" | "Reserva" }[]> {
  const contacts = await getDb().select({ name: contact.name }).from(contact)
    .where(scoped(contact.organizationId, org, sql`lower(${contact.name}) ~ '(agencia|agency|travel|tour|turismo|operador|excursiones)'`, sql`${contact.archivedAt} is null`)).limit(500);
  const bookings = await getSql()`select distinct left(b.value->>'agency',160) as name from marine_trip t cross join lateral jsonb_array_elements(coalesce(t.payload->'bookings','[]'::jsonb)) b(value) where t.organization_id=${org} and coalesce(b.value->>'agency','')<>'' limit 500`;
  return [
    ...contacts.filter(r => business.test(normalize(r.name))).map(r => ({ name: r.name, source: "CRM" as const })),
    ...bookings.map(r => ({ name: String(r.name), source: "Reserva" as const })),
  ];
}
function addName(state: State, name: string, source: "CRM" | "Reserva") {
  name = name.trim().slice(0,160);
  if (!normalize(name) || state.rows.some(r => matches(r,name))) return;
  if (state.rows.length >= 1000) fail(422, "limit", "Se alcanzó el límite de candidatos.");
  state.rows.push({ id: randomUUID(), name, source, host: "", url: "", morrocoy: false, b2b: false, fullDay: false, hints: [], reason: "", objection: "", excluded: false, stage: "new", next: "", updatedAt: new Date().toISOString(), kitUrl: "", aliases: [normalize(name)] });
}
export async function getAgencias(s: Actor) {
  await authorize(s);
  return withStore(`agencias:${s.organizationId}`, initial, async state => ({ ...present(state), organizationId: s.organizationId }));
}
export async function postAgencias(s: Actor, raw: unknown) {
  await authorize(s);
  if (!raw || typeof raw !== "object" || (raw as Record<string, unknown>).organizationId !== s.organizationId) fail(403, "organization_mismatch", "La organización cambió. Actualiza la página.");
  const { organizationId: _org, ...body } = raw as Record<string, unknown>;
  void _org;
  const parsed = command.safeParse(body);
  if (!parsed.success) fail(422, "invalid_input", "Revisa los datos de la solicitud.");
  const c = parsed.data;
  // Do not reserve a transaction while waiting for the discovery reads.
  const candidates = c.action === "scan" ? await discover(s.organizationId) : [];
  return withStore(`agencias:${s.organizationId}`, initial, async state => {
    present(state);
    if (state.version !== c.version) fail(409, "version_conflict", "Los datos cambiaron. Actualiza antes de continuar.");
    let warnings: string[] = [];
    if (c.action === "scan") {
      for (const r of candidates) addName(state, r.name, r.source);
    } else if (c.action === "import") {
      const result = ingestAgencies(c.urls, s.organizationId, state.rows);
      warnings = result.errors;
      for (const r of result.rows.slice(state.rows.length)) {
        if (state.rows.length >= 1000) fail(422, "limit", "Se alcanzó el límite de candidatos.");
        if (state.rows.some(x => matches(x,r.name,r.host))) { warnings.push("Dominio o nombre ya registrado."); continue; }
        state.rows.push({ ...r, id: randomUUID(), source: "URL", stage: "new", next: "", updatedAt: new Date().toISOString(), kitUrl: "", aliases: [normalize(r.name)] });
      }
    } else {
      const r = state.rows.find(x => x.id === c.id);
      if (!r) fail(404, "not_found", "Candidato no encontrado.");
      if (r.stage === "excluded") fail(409, "excluded", "La exclusión es permanente.");
      if (c.action === "qualify") {
        if (r.stage !== "new") fail(409, "invalid_stage", "Solo se califican candidatos nuevos.");
        if (state.rows.some(x => x.id !== r.id && matches(x,c.name))) fail(409, "duplicate", "Ya existe ese nombre.");
        r.aliases = [...new Set([...r.aliases, normalize(r.name), normalize(c.name)])];
        Object.assign(r, { name: c.name, morrocoy: c.morrocoy, b2b: c.b2b, fullDay: c.fullDay, reason: c.reason });
      } else if (c.action === "exclude") {
        r.stage = "excluded"; r.excluded = true; r.kitUrl = ""; r.next = "";
      } else if (c.action === "contact" || c.action === "followup") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(c.next) || Number.isNaN(Date.parse(c.next)) || new Date(c.next).toISOString().slice(0,10) !== c.next)
          fail(422, "invalid_date", "Fecha no válida.");
        if (c.action === "contact" ? r.stage !== "new" || !r.reason : r.stage !== "contacted")
          fail(409, "invalid_stage", "Completa el paso anterior.");
        r.stage = "contacted"; r.next = c.next;
      } else if (c.action === "accept") {
        if (r.stage !== "contacted") fail(409, "invalid_stage", "Registra primero el contacto.");
        r.stage = "accepted"; r.next = "";
      } else if (c.action === "approve") {
        if (r.stage !== "accepted") fail(409, "invalid_stage", "Se requiere aceptación confirmada.");
        r.stage = "approved";
      } else if (c.action === "kit") {
        if (r.stage !== "approved") fail(409, "invalid_stage", "Se requiere aprobación.");
        let u: URL;
        try { u = new URL(c.url); } catch { return fail(422, "invalid_url", "Enlace de Drive no válido."); }
        if (u.protocol !== "https:" || u.hostname !== "drive.google.com" || u.port || u.username || u.password || !/^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]{10,150}\/?$/.test(u.pathname))
          fail(422, "invalid_url", "Use un enlace público de carpeta de Drive.");
        r.kitUrl = `https://drive.google.com${u.pathname}`;
      }
      r.updatedAt = new Date().toISOString();
    }
    state.version++;
    return { ...present(state), organizationId: s.organizationId, warnings };
  });
}
