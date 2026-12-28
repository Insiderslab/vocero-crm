import { describe, expect, it } from "vitest";
import { formatMinor, ingestAgencies, parseMinor, prospectDraft, simulateGate, tourCommission } from "../../../src/lib/marine/agencies";

describe("laboratorio de agencias local", () => {
  it("una ruta mal codificada no bloquea la siguiente URL válida", () => {
    const batch = ingestAgencies("https://example.com/%zz\nhttps://example.com/morrocoy", "org");
    expect(batch.errors).toHaveLength(1);
    expect(batch.rows.map(row => row.host)).toEqual(["example.com"]);
  });
  it("normaliza dominios y conserva exclusiones al deduplicar", () => {
    const first = ingestAgencies("https://WWW.example.com./morrocoy/full-day", "org-a");
    expect(first.rows[0]).toMatchObject({ host: "example.com", morrocoy: false, fullDay: false, hints: ["Morrocoy", "Full day"] });
    const next = ingestAgencies("https://example.com/grupos", "org-a", first.rows.map(r => ({ ...r, excluded: true })));
    expect(next.rows).toHaveLength(1);
    expect(next.errors).toHaveLength(1);
    expect(next.rows[0]?.excluded).toBe(true);
    expect(prospectDraft(first.rows[0]!)).toContain("posible colaboración");
    expect(prospectDraft({ ...first.rows[0]!, b2b: true, fullDay: true })).toContain("día completo para agencias");
  });
  it("rechaza URLs inseguras y organización vacía", () => {
    expect(ingestAgencies("http://example.com\nhttps://user:pass@example.com\nhttps://127.0.0.1\nhttps://localhost", "org").errors).toHaveLength(4);
    expect(ingestAgencies("https://example.com", "").rows).toHaveLength(0);
  });
  it("bloquea cada condición de acceso inválida", () => {
    const gate = { organization: "a", agency: "b", recordOrganization: "a", recordAgency: "b", approved: true, accepted: true, revoked: false, version: "1", currentVersion: "1", from: 0, until: 10, now: 5 };
    expect(simulateGate(gate)).toHaveLength(3);
    for (const patch of [{ recordOrganization: "x" }, { recordAgency: "x" }, { approved: false }, { accepted: false }, { revoked: true }, { currentVersion: "2" }, { now: 10 }, { now: -1 }, { now: NaN }]) {
      expect(simulateGate({ ...gate, ...patch })).toEqual([]);
    }
  });
  it("calcula solo el tour neto en unidades mínimas", () => {
    expect(tourCommission(10000, 2000, 3000, "USD", "confirmed")).toBe(800);
    expect(tourCommission(15, 0, 0, "VES", "confirmed")).toBe(2);
    expect(tourCommission(100, 0, 0, "USD", "cancelled")).toBe(0);
    for (const args of [[100, 101, 0, "USD", "confirmed"], [100, 0, null, "USD", "confirmed"], [-1, 0, 0, "USD", "confirmed"], [1.5, 0, 0, "USD", "confirmed"], [100, 0, 0, "", "confirmed"], [100, 0, 0, "USD", "pending"]] as const) {
      expect(tourCommission(args[0], args[1], args[2], args[3], args[4])).toBeNull();
    }
  });
  it("convierte importes decimales sin redondeo binario", () => {
    expect(["100,00", "20.00", "30", "0,05", "1.2"].map(parseMinor)).toEqual([10000, 2000, 3000, 5, 120]);
    for (const value of ["", "-1", "1,234", "1e2", "1.000,00", "9007199254740992"]) expect(parseMinor(value)).toBeNull();
    expect(formatMinor(tourCommission(parseMinor("100,00"), parseMinor("20.00"), parseMinor("30"), "USD", "confirmed")!, "USD")).toBe("8,00 USD");
  });
});
