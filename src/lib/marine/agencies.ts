export type Prospect = { host: string; url: string; name: string; morrocoy: boolean; b2b: boolean; fullDay: boolean; hints: string[]; reason: string; objection: string; excluded: boolean };
export type AgencyBatch = { rows: Prospect[]; errors: string[] };

// One public URL per line. All parsing is local. Organization is part of the key.
export function ingestAgencies(input: string, organizationId: string, previous: Prospect[] = []): AgencyBatch {
  const rows = [...previous], errors: string[] = [];
  if (!organizationId.trim()) return { rows, errors: ["Falta la organización."] };
  const key = (host: string) => JSON.stringify([organizationId, host]);
  const seen = new Set(rows.map(r => key(r.host)));
  for (const [i, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      const url = new URL(line.trim());
      const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
      // Public DNS names only. Reject IP literals, credentials and nonstandard ports.
      if (url.protocol !== "https:" || url.username || url.password || url.port || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(host) || host.includes("..") || /\.(localhost|local|internal|test|invalid)$/.test(host)) throw Error();
      if (seen.has(key(host))) { errors.push(`Línea ${i + 1} · dominio duplicado: ${host}`); continue; }
      seen.add(key(host));
      const hint = decodeURIComponent(url.pathname).toLowerCase();
      const morrocoy = hint.includes("morrocoy"), b2b = /b2b|agencia|grupo/.test(hint), fullDay = /full.?day|dia completo|día completo/.test(hint);
      rows.push({ host, url: url.href, name: host, morrocoy: false, b2b: false, fullDay: false, hints: [...(morrocoy ? ["Morrocoy"] : []), ...(b2b ? ["B2B"] : []), ...(fullDay ? ["Full day"] : [])], reason: "", objection: "", excluded: false });
    } catch { errors.push(`Línea ${i + 1} · URL HTTPS pública no válida.`); }
  }
  return { rows, errors };
}

export function prospectDraft(p: Prospect): string {
  const focus = p.b2b && p.fullDay ? "su oferta de día completo para agencias" : p.b2b ? "su trabajo con agencias" : p.fullDay ? "su oferta de día completo" : "su operación";
  return `Hola, equipo de ${p.name || p.host}. Estamos explorando posibles alianzas para experiencias en catamarán en Morrocoy. Nos gustaría conocer mejor ${focus} y los requisitos para una posible colaboración. ¿Les interesaría conversar? Quedamos atentos. ${p.objection.trim() ? "Podemos conversar también sobre las dudas que nos compartan." : ""}`.trim();
}

// Accept up to two decimal places, with either separator. No floating-point parsing.
export function parseMinor(value: string): number | null {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match?.[1]) return null;
  const minor = Number(match[1] + (match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function formatMinor(minor: number, currency: string): string {
  const digits = String(minor).padStart(3, "0");
  return `${digits.slice(0, -2)},${digits.slice(-2)} ${currency}`;
}

export type Gate = { organization: string; agency: string; recordOrganization: string; recordAgency: string; approved: boolean; accepted: boolean; revoked: boolean; version: string; currentVersion: string; from: number; until: number; now: number };
export function simulateGate(g: Gate): string[] {
  const valid = !!g.organization && !!g.agency && g.organization === g.recordOrganization && g.agency === g.recordAgency && g.approved && g.accepted && !g.revoked && !!g.version && g.version === g.currentVersion && [g.from, g.until, g.now].every(Number.isFinite) && g.from <= g.now && g.now < g.until;
  return valid ? ["Ficha descriptiva del tour", "Condiciones comerciales propuestas", "Guía de marca propuesta"] : [];
}

export function tourCommission(tour: number | null, refunded: number | null, extras: number | null, currency: string, status: string): number | null {
  if (!["USD", "VES"].includes(currency) || !["confirmed", "cancelled"].includes(status) || ![tour, refunded, extras].every(n => n !== null && Number.isSafeInteger(n) && n >= 0)) return null;
  if (tour === null || refunded === null || refunded > tour) return null;
  if (status === "cancelled") return 0;
  return Math.floor((tour - refunded) / 10) + ((tour - refunded) % 10 >= 5 ? 1 : 0);
}
