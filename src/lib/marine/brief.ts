import { createHmac } from "node:crypto";
import { getEnv } from "@/lib/env";
import { calendarText, foldCalendarLine } from "@/lib/booking/ical";
import { isServiceActive, SERVICE_LABELS } from "@/lib/marine/guardia";
import type { MarineTrip } from "@/lib/marine/types";

export type BriefRow = { label: string; quantity: number; status: string };
const zone = "America/Caracas";
const statusLabels: Record<string,string> = { pending: "Pendiente", doing: "En curso" };
const utc = (value:string) => new Date(value).toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");

export function personalRows(trip:MarineTrip, memberId:string):BriefRow[] {
  if (!memberId || !["planned","boarding","underway"].includes(trip.status) || !Number.isSafeInteger(trip.revision) || trip.revision < 0 || ![trip.startAt,trip.endAt,trip.updatedAt].every(v => Number.isFinite(Date.parse(v)))) return [];
  return trip.payload.services.filter(s =>
    Number.isSafeInteger(s.quantity) && s.quantity > 0 && s.assignedMemberId === memberId && (s.status === "pending" || s.status === "doing") &&
    isServiceActive({ status:trip.status, bookings:trip.payload.bookings }, s.bookingId)
  ).map(s => ({
    label: s.serviceKind && Object.hasOwn(SERVICE_LABELS, s.serviceKind) ? SERVICE_LABELS[s.serviceKind] : "Otra tarea",
    quantity:s.quantity, status:statusLabels[s.status]!,
  }));
}

/** Personal, minimal snapshot. No free text or addressing information enters either format. */
export function renderMarineBrief(trip:MarineTrip, memberId:string, format:"ics"|"email"):string|null {
  const rows = personalRows(trip,memberId);
  if (!rows.length) return null;
  const detail = rows.map(r => `${r.label} · ${r.quantity} · ${r.status}`).join("\n");
  if (format === "email") {
    const time = (v:string) => new Intl.DateTimeFormat("es-VE",{timeZone:zone,dateStyle:"medium",timeStyle:"short"}).format(new Date(v));
    const body = `Tareas personales\n${time(trip.startAt)} – ${time(trip.endAt)} (${zone})\n\n${detail}\n\nConsulta /nautica para ver los detalles.\n`;
    const encoded = Buffer.from(body,"utf8").toString("base64").match(/.{1,76}/g)!.join("\r\n");
    return ["X-Unsent: 1","Subject: Tareas personales","MIME-Version: 1.0","Content-Type: text/plain; charset=UTF-8","Content-Transfer-Encoding: base64","",encoded,""].join("\r\n");
  }
  const uid = createHmac("sha256", Buffer.from(getEnv().ENCRYPTION_KEY,"base64"))
    .update(JSON.stringify(["marine-personal-brief-v1",trip.organizationId,memberId,trip.id])).digest("hex");
  return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Heili//Marine//ES","CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",`UID:${uid}@heili-orbit`,`DTSTAMP:${utc(trip.updatedAt)}`,
    `DTSTART:${utc(trip.startAt)}`,`DTEND:${utc(trip.endAt)}`,`SEQUENCE:${trip.revision}`,
    "SUMMARY:Tareas personales",`DESCRIPTION:${calendarText(detail + "\n" + zone + "\nConsulta /nautica para ver los detalles.")}`,
    "STATUS:CONFIRMED","CLASS:PRIVATE","END:VEVENT","END:VCALENDAR"].map(foldCalendarLine).join("\r\n")+"\r\n";
}
