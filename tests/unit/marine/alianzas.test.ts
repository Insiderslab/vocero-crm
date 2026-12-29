import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/marine/store";
import { getAgencias, postAgencias } from "@/lib/marine/alianzas";

const mock = vi.hoisted(() => ({
  states: new Map<string, unknown>(),
  actors: new Map<string, Actor>(),
  contacts: [] as { name: string }[],
  bookings: [] as { name: string }[],
  query: vi.fn(),
}));
vi.mock("@/lib/marine/store", () => ({
  directoryFile: async () => null,
  currentActor: async (org: string, user: string) => mock.actors.get(org + ":" + user) ?? null,
  withStore: async <T, R>(scope: string, initial: () => T, fn: (s: T) => Promise<R>) => {
    const data = structuredClone((mock.states.get(scope) as T | undefined) ?? initial());
    const result = await fn(data);
    mock.states.set(scope, data);
    return result;
  },
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => mock.contacts }) }) }) }),
  getSql: () => async (...args: unknown[]) => { mock.query(...args); return mock.bookings; },
}));
const owner: Actor = { organizationId: "org-a", userId: "user", memberId: "member-a", role: "owner" };
const other: Actor = { organizationId: "org-b", userId: "user", memberId: "member-b", role: "admin" };
const member: Actor = { organizationId: "org-a", userId: "crew", memberId: "crew-a", role: "member" };
const post = (version: number, action: string, data: Record<string, unknown> = {}, actor = owner) =>
  postAgencias(actor, { organizationId: actor.organizationId, version, action, ...data });

beforeEach(() => {
  mock.states.clear(); mock.actors.clear(); mock.query.mockClear();
  mock.contacts = []; mock.bookings = [];
  for (const actor of [owner, other, member]) mock.actors.set(actor.organizationId + ":" + actor.userId, actor);
});
describe("alianzas persistentes", () => {
  it("denies crew, stale membership and cross-organization requests", async () => {
    await expect(getAgencias(member)).rejects.toMatchObject({ status: 403 });
    await expect(getAgencias({ ...owner, memberId: "member-b" })).rejects.toMatchObject({ status: 403 });
    await expect(postAgencias(owner, { organizationId: "org-b", version: 0, action: "scan" })).rejects.toMatchObject({ status: 403 });
    mock.actors.delete("org-a:user");
    await expect(getAgencias(owner)).rejects.toMatchObject({ status: 403 });
  });
  it("imports, deduplicates, qualifies and requires acceptance and approval before kit", async () => {
    let v = await post(0, "import", { urls: "https://agenciademo.example.org/morrocoy\nhttps://www.agenciademo.example.org/\nhttp://127.0.0.1/" });
    expect(v.rows).toHaveLength(1);
    expect(v.warnings).toHaveLength(2);
    const id = v.rows[0]!.id;
    const kit = { id, url: "https://drive.google.com/drive/folders/abcdefghijklmnop", confirmed: true };
    await expect(post(v.version, "kit", kit)).rejects.toMatchObject({ code: "invalid_stage" });
    await expect(post(v.version, "approve", { id })).rejects.toMatchObject({ code: "invalid_stage" });
    await expect(post(0, "exclude", { id })).rejects.toMatchObject({ code: "version_conflict" });
    v = await post(v.version, "qualify", { id, name: "Agencia Demo", morrocoy: true, b2b: true, fullDay: false, reason: "Opera en Morrocoy" });
    expect(v.rows[0]).toMatchObject({ score: 6, nextAction: "Preparar contacto" });
    v = await post(v.version, "contact", { id, next: "2027-01-05" });
    await expect(post(v.version, "kit", kit)).rejects.toMatchObject({ code: "invalid_stage" });
    v = await post(v.version, "accept", { id });
    v = await post(v.version, "approve", { id });
    await expect(post(v.version, "kit", { ...kit, url: "https://drive.google.com.evil.example/folders/abcdefghijklmnop" })).rejects.toMatchObject({ code: "invalid_url" });
    v = await post(v.version, "kit", kit);
    expect(v.rows[0]?.draft).toContain(kit.url);
    expect((await getAgencias(other)).rows).toHaveLength(0);
    await expect(post(0, "exclude", { id }, other)).rejects.toMatchObject({ code: "not_found" });
  });
  it("scans scoped sources, preserves exclusion across renaming and rescans", async () => {
    mock.contacts = [{ name: "Agencia Azul" }, { name: "Persona" }];
    mock.bookings = [{ name: "Viajes Norte" }, { name: "Agencia Azul" }];
    let v = await post(0, "scan");
    expect(v.rows).toHaveLength(2);
    expect(mock.query.mock.calls[0]?.slice(1)).toContain("org-a");
    const id = v.rows.find(r => r.name === "Agencia Azul")!.id;
    v = await post(v.version, "qualify", { id, name: "Azul Tours", morrocoy: false, b2b: false, fullDay: false, reason: "Revisar" });
    v = await post(v.version, "exclude", { id });
    v = await post(v.version, "scan");
    v = await post(v.version, "import", { urls: "https://agenciaazul.com/tours" });
    expect(v.rows).toHaveLength(2);
    expect(v.rows.find(r => r.id === id)?.stage).toBe("excluded");
    await expect(post(v.version, "accept", { id })).rejects.toMatchObject({ code: "excluded" });
  });
  it("rejects malformed or unexpected input and invalid dates", async () => {
    await expect(post(0, "scan", { unexpected: true })).rejects.toMatchObject({ code: "invalid_input" });
    let v = await post(0, "import", { urls: "https://example.org/" });
    const id = v.rows[0]!.id;
    v = await post(v.version, "qualify", { id, name: "Demo", morrocoy: false, b2b: false, fullDay: false, reason: "Revisar" });
    await expect(post(v.version, "contact", { id, next: "2027-02-31" })).rejects.toMatchObject({ code: "invalid_date" });
  });
});
