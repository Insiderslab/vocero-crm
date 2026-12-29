import { createHash } from "node:crypto";
import { z } from "zod";
import { directoryFile } from "./store";

const plain = z.string().trim().min(1).max(120).refine(s => !/[\p{C}<>@]/u.test(s));
const company = z.object({
  name: plain, state: plain, municipality: plain,
  host: z.string().max(160).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,20}$|^$/),
  instagram: z.string().regex(/^(?:[a-z0-9_][a-z0-9._]{0,28}[a-z0-9_])?$/),
}).strict().refine(c => c.host || c.instagram);
const timestamp = z.string().datetime().refine(t => Date.parse(t) <= Date.now() + 60_000);
const snapshot = z.object({ refreshedAt: timestamp, rows: z.array(company).min(50).max(600) }).strict();
const status = z.object({ attemptedAt: timestamp, failed: z.boolean() }).strict();
const normalize = (s:string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g, "");

function rank(row: z.infer<typeof company>) {
  const region = normalize(row.state);
  const score = region === "falcon" ? 100 : region === "carabobo" ? 80 :
    ["aragua","miranda","distritocapital"].includes(region) ? 60 : 40;
  const key = createHash("sha256").update(JSON.stringify(row)).digest("hex");
  return { ...row, key, score: score + (row.host && row.instagram ? 5 : 0) };
}

export async function readDirectory() {
  const attempt = status.safeParse(await directoryFile("status.json").catch(() => null)).data;
  const latest = snapshot.safeParse(await directoryFile("avavit.json").catch(() => null)).data;
  const rows: ReturnType<typeof rank>[] = [];
  const seen = new Set<string>();
  for (const row of latest?.rows ?? []) {
    const keys = ["n:"+normalize(row.name), row.host && "h:"+row.host, row.instagram && "i:"+row.instagram].filter(Boolean);
    if (keys.some(key => seen.has(key))) continue;
    keys.forEach(key => seen.add(key));
    rows.push(rank(row));
  }
  const valid = latest && rows.length >= 50;
  const refreshedAt = valid ? latest.refreshedAt : null;
  const stale = !refreshedAt || Date.now() - Date.parse(refreshedAt) > 9 * 86400_000;
  return {
    refreshedAt, attemptedAt: attempt?.attemptedAt ?? null, stale,
    failed: !attempt || attempt.failed || !valid,
    rows: valid ? rows.sort((a,b) => b.score - a.score || a.name.localeCompare(b.name,"es") || a.key.localeCompare(b.key)) : [],
  };
}
