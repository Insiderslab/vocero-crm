import { describe, expect, it } from "vitest";
import { getSql } from "@/lib/db";
import { POST as webhookPost } from "@/app/api/webhooks/[channel]/[webhookToken]/route";
import { isTransientStoreError } from "@/server/channels/core/transient-error";
import { saveCredentials } from "@/server/whatsapp/credentials";
import { waFixture } from "./fixtures/whatsapp";
import { postWebhook, recordedRequests, sign } from "./harness";
import { ORG_A, ORG_B, ORGS } from "./setup";

/**
 * Durabilità del percorso ufficiale webhook Meta → CRM (diretto, senza
 * provider terzi). Payload SINTETICI delle fixture golden: nessun token,
 * numero o conversazione reale; `fetch` è intercettato dall'arnés e ogni host
 * esterno è bloccato e registrato.
 *
 * Contratto con Meta: Meta riconsegna un evento finché non riceve un 2xx.
 * Quindi un 2xx deve arrivare SOLO dopo che l'evento è salvato; se il CRM non
 * riesce a salvarlo (database o processo temporaneamente indisponibile) deve
 * rispondere 5xx, così Meta riprova. Lo stesso `wa_message_id` riconsegnato
 * resta UNO nel CRM.
 */

const sql = () => getSql();

/**
 * Il CRM che non riesce a scrivere i messaggi. `transient`: database
 * temporaneamente indisponibile (SQLSTATE 57P03, «il server non accetta ancora
 * connessioni», come durante un riavvio). Altrimenti un errore permanente
 * (P0001 generico), che ritentare non risolverebbe.
 */
async function messageWritesFail(kind: "transient" | "permanent" = "transient", onlyWamid?: string) {
  const errcode = kind === "transient" ? "57P03" : "P0001";
  // `onlyWamid` (sintetico, delle fixture): il guasto colpisce solo quel messaggio del lotto.
  const guard = onlyWamid ? `if new.wa_message_id is distinct from '${onlyWamid.replace(/'/g, "")}' then return new; end if;` : "";
  await sql().unsafe(`
    create or replace function golden_message_offline() returns trigger language plpgsql as $$
    begin ${guard} raise exception 'golden: scrittura rifiutata' using errcode = '${errcode}'; end $$;
    create trigger golden_message_offline before insert on message
      for each row execute function golden_message_offline();
  `);
}
async function messageWritesRecover() {
  await sql().unsafe(`
    drop trigger if exists golden_message_offline on message;
    drop function if exists golden_message_offline();
  `);
}

async function messagesOf(org: string, wamid: string) {
  const [r] = await sql()<{ n: number }[]>`
    select count(*)::int as n from message where organization_id = ${org} and wa_message_id = ${wamid}`;
  return r!.n;
}

async function conversationOf(org: string) {
  return sql()<{ unread_count: number; last_inbound_at: Date | null }[]>`
    select unread_count, last_inbound_at from conversation where organization_id = ${org} and is_test = false`;
}

/** POST alla route vera SENZA eseguire `after()`: ciò che resta in coda è perso se il processo riparte. */
async function postWithoutAfter(payload: unknown) {
  const token = process.env.META_WEBHOOK_VERIFY_TOKEN!;
  const raw = JSON.stringify(payload);
  const res = await webhookPost(
    new Request(`http://localhost:3000/api/webhooks/wa/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(raw, process.env.META_APP_SECRET!) },
      body: raw,
    }),
    { params: Promise.resolve({ channel: "wa", webhookToken: token }) }
  );
  return res.status;
}

/** Riavvio del processo: il lavoro rimasto in coda in memoria non viene mai eseguito. */
function restartProcess() {
  (globalThis as unknown as { __goldenAfter?: unknown[] }).__goldenAfter = [];
}

const WAMID_A = "wamid.golden.in.text.1";

/** Nessuna richiesta in uscita di nessun tipo (Graph, Wapi, IA o altri host). */
function noExternalCalls() {
  expect(recordedRequests()).toEqual([]);
}

async function countAll(org: string) {
  const [r] = await sql()<{ n: number }[]>`select count(*)::int as n from message where organization_id = ${org}`;
  return r!.n;
}

describe("webhook ufficiale → CRM: destinatario temporaneamente indisponibile", () => {
  it("se il CRM non salva il messaggio risponde 5xx (Meta riprova); al nuovo invio lo salva una volta sola", async () => {
    await messageWritesFail();
    let first: number;
    try {
      first = (await postWebhook(waFixture("inbound-text-mx"))).status;
    } finally {
      await messageWritesRecover();
    }
    expect(await messagesOf(ORG_A, WAMID_A)).toBe(0);
    // Un 2xx qui direbbe a Meta «consegnato» e il messaggio sarebbe perso per sempre.
    expect(first).toBeGreaterThanOrEqual(500);

    // Meta riconsegna lo stesso evento quando il CRM è di nuovo disponibile.
    const retry = await postWebhook(waFixture("inbound-text-mx"));
    expect(retry.status).toBe(200);
    expect(await messagesOf(ORG_A, WAMID_A)).toBe(1);
    const conv = await conversationOf(ORG_A);
    expect(conv).toHaveLength(1);
    expect(conv[0]!.unread_count).toBe(1);
    expect(conv[0]!.last_inbound_at).not.toBeNull();
    noExternalCalls();
  });

  it("errore permanente (ritentare non serve): resta 200 senza scritture, come prima", async () => {
    await messageWritesFail("permanent");
    let status: number;
    try {
      status = (await postWebhook(waFixture("inbound-text-mx"))).status;
    } finally {
      await messageWritesRecover();
    }
    expect(status).toBe(200);
    expect(await messagesOf(ORG_A, WAMID_A)).toBe(0);
    noExternalCalls();
  });

  it("un 2xx arriva solo a messaggio già salvato: un riavvio subito dopo la risposta non lo perde", async () => {
    const status = await postWithoutAfter(waFixture("inbound-text-mx"));
    const savedBeforeAnyBackgroundWork = await messagesOf(ORG_A, WAMID_A);
    restartProcess();
    expect(status).toBe(200);
    expect(savedBeforeAnyBackgroundWork).toBe(1);
    noExternalCalls();
  });
});

describe("webhook ufficiale → CRM: lotti, echi e storico con il database indisponibile", () => {
  it("lotto di 3 messaggi interrotto al secondo: 5xx, poi la riconsegna completa il lotto senza doppioni", async () => {
    await messageWritesFail("transient", "wamid.golden.in.multi.2");
    let first: number;
    try {
      first = (await postWebhook(waFixture("inbound-multi"))).status;
    } finally {
      await messageWritesRecover();
    }
    expect(first).toBeGreaterThanOrEqual(500);
    expect(await messagesOf(ORG_A, "wamid.golden.in.multi.1")).toBe(1);
    expect(await messagesOf(ORG_A, "wamid.golden.in.multi.2")).toBe(0);

    expect((await postWebhook(waFixture("inbound-multi"))).status).toBe(200);
    expect(await messagesOf(ORG_A, "wamid.golden.in.multi.1")).toBe(1);
    expect(await messagesOf(ORG_A, "wamid.golden.in.multi.2")).toBe(1);
    // Il terzo è del numero di B: finisce solo in B.
    expect(await messagesOf(ORG_B, "wamid.golden.in.multi.3")).toBe(1);
    expect(await messagesOf(ORG_A, "wamid.golden.in.multi.3")).toBe(0);
    noExternalCalls();
  });

  it("eco (risposta dal telefono) con il database indisponibile: 5xx, poi salvato una volta sola", async () => {
    await messageWritesFail();
    let first: number;
    try {
      first = (await postWebhook(waFixture("echo-text"))).status;
    } finally {
      await messageWritesRecover();
    }
    expect(first).toBeGreaterThanOrEqual(500);
    expect(await messagesOf(ORG_A, "wamid.golden.echo.1")).toBe(0);
    expect((await postWebhook(waFixture("echo-text"))).status).toBe(200);
    expect((await postWebhook(waFixture("echo-text"))).status).toBe(200);
    expect(await messagesOf(ORG_A, "wamid.golden.echo.1")).toBe(1);
    noExternalCalls();
  });

  it("storico della coexistence con il database indisponibile: 5xx, poi importato senza doppioni", async () => {
    // Lo storico si importa solo per un collegamento in coexistence.
    const a = ORGS.A;
    await saveCredentials({
      organizationId: a.id,
      wabaId: a.wabaId,
      phoneNumberId: a.phoneNumberId,
      token: a.token,
      displayPhoneNumber: a.displayPhoneNumber,
      verifiedName: a.verifiedName,
      onboardingMode: "coexistence",
    });
    await messageWritesFail();
    let first: number;
    try {
      first = (await postWebhook(waFixture("history-two-threads"))).status;
    } finally {
      await messageWritesRecover();
    }
    expect(first).toBeGreaterThanOrEqual(500);
    expect(await countAll(ORG_A)).toBe(0);
    expect((await postWebhook(waFixture("history-two-threads"))).status).toBe(200);
    const imported = await countAll(ORG_A);
    expect(imported).toBeGreaterThan(0);
    expect((await postWebhook(waFixture("history-two-threads"))).status).toBe(200);
    expect(await countAll(ORG_A)).toBe(imported);
    noExternalCalls();
  });
});

describe("isTransientStoreError: quando Meta deve riconsegnare", () => {
  const err = (code: string, cause?: unknown) => Object.assign(new Error(code), { code, cause });
  it.each(["57P03", "57P01", "08006", "08001", "53300", "40P01", "40001", "55P03", "25006", "ECONNREFUSED", "ENOTFOUND", "CONNECTION_CLOSED", "CONNECT_TIMEOUT"])(
    "%s → temporaneo",
    (code) => expect(isTransientStoreError(err(code))).toBe(true)
  );
  it.each(["23505", "23502", "P0001", "42P01", "22P02", "08P01", "53400"])("%s → permanente", (code) =>
    expect(isTransientStoreError(err(code))).toBe(false)
  );
  it("segue la causa di un errore avvolto; niente codice → permanente", () => {
    expect(isTransientStoreError(new Error("wrap", { cause: err("ECONNRESET") }))).toBe(true);
    expect(isTransientStoreError(new Error("senza codice"))).toBe(false);
    expect(isTransientStoreError(null)).toBe(false);
  });
});

describe("webhook ufficiale → CRM: idempotenza e isolamento", () => {
  it("lo stesso wa_message_id consegnato tre volte resta un solo messaggio (non letti = 1)", async () => {
    for (let i = 0; i < 3; i++) expect((await postWebhook(waFixture("inbound-text-mx"))).status).toBe(200);
    expect(await messagesOf(ORG_A, WAMID_A)).toBe(1);
    expect((await conversationOf(ORG_A))[0]!.unread_count).toBe(1);
    noExternalCalls();
  });

  it("ogni evento finisce solo nell'organizzazione del suo numero; numero sconosciuto → niente salvato, 200", async () => {
    await postWebhook(waFixture("inbound-text-mx"));
    await postWebhook(waFixture("inbound-text-b"));
    const [a] = await sql()<{ n: number }[]>`select count(*)::int as n from message where organization_id = ${ORG_A}`;
    const [b] = await sql()<{ n: number }[]>`select count(*)::int as n from message where organization_id = ${ORG_B}`;
    expect(a!.n).toBe(1);
    expect(b!.n).toBe(1);
    // Nessun messaggio di A è visibile con l'organizzazione di B, e viceversa.
    const [cross] = await sql()<{ n: number }[]>`
      select count(*)::int as n from message m join conversation c on c.id = m.conversation_id
      where c.organization_id <> m.organization_id`;
    expect(cross!.n).toBe(0);
    expect(ORGS.A.phoneNumberId).not.toBe(ORGS.B.phoneNumberId);

    const before = await sql()<{ n: number }[]>`select count(*)::int as n from message`;
    const unknown = await postWebhook(waFixture("unknown-phone-number-id"));
    const after = await sql()<{ n: number }[]>`select count(*)::int as n from message`;
    expect(unknown.status).toBe(200);
    expect(after[0]!.n).toBe(before[0]!.n);
    noExternalCalls();
  });
});
