import type { MarineTripView } from "./types";
export const SERVICE_LABELS = { paella: "Paella", float: "Colchoneta flotante", attention: "Atención a bordo" } as const;
export type ServiceKind = keyof typeof SERVICE_LABELS;
export function isServiceActive(trip: Pick<MarineTripView, "status" | "bookings">, bookingId: string | null): boolean {
  return ["planned", "boarding", "underway"].includes(trip.status) &&
    (bookingId === null || trip.bookings.some(b => b.id === bookingId && b.status === "confirmed"));
}
