/**
 * ¿El error (o su causa) es una base de datos TEMPORALMENTE no disponible?
 * Una sola fuente para la regla (webhook de canal, ingesta, coexistence): con
 * un error transitorio el webhook responde 5xx y Meta reentrega el evento (la
 * reentrega es segura por la idempotencia del ID externo); con uno permanente
 * se registra y se responde 200, porque reintentar no lo arreglaría.
 *
 * `postgres` (3.4.x) pone `.code` en el error lanzado, tanto en `PostgresError`
 * (SQLSTATE) como en los errores de conexión; se sigue `.cause` por si una
 * versión futura del ORM los envuelve.
 */

/** Clases SQLSTATE enteras: 08 conexión, 53 recursos. */
const TRANSIENT_SQLSTATE_CLASSES = ["08", "53"];
/** Excepciones deterministas dentro de esas clases. */
const PERMANENT_SQLSTATE = ["08P01", "53400"];
/**
 * Parada o arranque (57P01-03), consulta cancelada (57014), serialización y
 * deadlock (40001, 40P01), lock no obtenido por `lock_timeout` (55P03),
 * transacción de solo lectura durante un failover o en un standby (25006).
 */
const TRANSIENT_SQLSTATE = ["57P01", "57P02", "57P03", "57014", "40001", "40P01", "55P03", "25006"];
/** Errores de red del driver `postgres` y de Node: la BD no se alcanza. */
const TRANSIENT_NETWORK = [
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT",
];

export function isTransientStoreError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 5; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") {
      if (TRANSIENT_NETWORK.includes(code) || TRANSIENT_SQLSTATE.includes(code)) return true;
      if (
        /^[0-9A-Z]{5}$/.test(code) &&
        !PERMANENT_SQLSTATE.includes(code) &&
        TRANSIENT_SQLSTATE_CLASSES.includes(code.slice(0, 2))
      ) {
        return true;
      }
    }
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
