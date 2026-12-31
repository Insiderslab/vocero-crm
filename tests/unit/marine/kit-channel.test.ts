import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  receipt: vi.fn(), query: vi.fn(), decrypt: vi.fn(), fetch: vi.fn(),
  env: { META_APP_SECRET: "synthetic", WAPI_BASE_URL: undefined as string | undefined,
    META_GRAPH_BASE_URL: "https://graph.facebook.com", META_GRAPH_API_VERSION: "v25.0" },
}));
vi.mock("@/lib/marine/kit-receipt", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/marine/kit-receipt")>(), readKitVerifier: mocks.receipt,
}));
vi.mock("@/lib/db", () => ({ getSql: () => mocks.query }));
vi.mock("@/lib/env", () => ({ getEnv: () => mocks.env }));
vi.mock("@/lib/crypto", () => ({ decryptSecret: mocks.decrypt }));
vi.mock("@/server/channels/whatsapp/send", () => ({
  graphPayloadOf: (to: string, message: { text: string }) => ({ messaging_product: "whatsapp", to, type: "text", text: { body: message.text } }),
}));
import { findKitRecipient, recentKitRequests, sendKitReply } from "@/lib/marine/kit-channel";

const sender = { organizationId: "org-a", accountId: "account-a", phoneNumberId: "12345", businessPhone: "+58 412 111 1111" };
const request = "Quiero recibir por WhatsApp el kit de agencias de La Bambola. Código: 0123456789abcdef0123456789abcdef";
const recipient = { phone: "584121234567", messageId: "wamid.synthetic" };
function row() {
  return { message_id: recipient.messageId, identity: recipient.phone, contact_phone: "+58 412 123 4567",
    display_phone: "+58 412 111 1111", secret_cipher: "cipher", secret_iv: "iv", secret_tag: "tag",
    created_ms: Date.now() - 1000, provider_ms: Date.now() - 2000, superseded: false };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.META_APP_SECRET = "synthetic";
  mocks.env.WAPI_BASE_URL = undefined;
  mocks.env.META_GRAPH_BASE_URL = "https://graph.facebook.com";
  mocks.receipt.mockResolvedValue(()=>true);
  mocks.decrypt.mockReturnValue("synthetic-token");
  vi.stubGlobal("fetch", mocks.fetch);
});

describe("kit channel", () => {
  it("binds exact request to the pinned organization and account", async () => {
    mocks.query.mockResolvedValue([row()]);
    expect(await findKitRecipient(sender, request)).toEqual(recipient);
    const [parts, ...values] = mocks.query.mock.calls[0]!;
    expect(parts.join(" ")).toContain("a.id=");
    expect(parts.join(" ")).toContain("m.organization_id=");
    expect(parts.join(" ")).toContain("n.wa_timestamp >= m.wa_timestamp");
    expect(parts.join(" ")).toContain("v.is_test=false");
    expect(parts.join(" ")).toContain("other.contact_id=c.id");
    expect(values).toEqual([sender.organizationId, sender.accountId, sender.phoneNumberId, request]);
  });
  it("suppresses a fresh CRM fallback time without a signed provider receipt, including at handoff", async () => {
    mocks.query.mockResolvedValue([row()]);
    mocks.receipt.mockResolvedValue(()=>false);
    expect(await findKitRecipient(sender,request)).toBeNull();
    expect(await sendKitReply(sender,request,recipient,"https://example.invalid/kit")).toBe("suppressed");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("rejects malformed requests and unsigned or gateway configuration", async () => {
    expect(await findKitRecipient(sender, request + " ")).toBeNull();
    mocks.env.META_APP_SECRET = "";
    expect(await findKitRecipient(sender, request)).toBeNull();
    mocks.env.META_APP_SECRET = "synthetic";
    mocks.env.WAPI_BASE_URL = "https://example.invalid";
    expect(await recentKitRequests(sender)).toEqual([]);
    mocks.env.WAPI_BASE_URL = undefined;
    mocks.env.META_GRAPH_BASE_URL = "https://example.invalid";
    expect(await findKitRecipient(sender, request)).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it("rejects duplicate, superseded, stale, future and mismatched identities", async () => {
    for (const rows of [[row(), row()], [{ ...row(), superseded: true }],
      [{ ...row(), provider_ms: Date.now() - 3600001 }], [{ ...row(), created_ms: Date.now() + 60000 }],
      [{ ...row(), identity: "bsuid:abc" }], [{ ...row(), contact_phone: "584121234568" }],
      [{ ...row(), display_phone: "584122222222" }], [{ ...row(), message_id: "fake" }]]) {
      mocks.query.mockResolvedValueOnce(rows);
      expect(await findKitRecipient(sender, request)).toBeNull();
    }
  });
  it("rechecks before sending and rejects changed message or opt-out", async () => {
    mocks.query.mockResolvedValueOnce([{ ...row(), superseded: true }])
      .mockResolvedValueOnce([{ ...row(), message_id: "wamid.other" }]);
    expect(await sendKitReply(sender, request, recipient, "https://example.invalid/kit")).toBe("suppressed");
    expect(await sendKitReply(sender, request, recipient, "https://example.invalid/kit")).toBe("suppressed");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("observes a BAJA committed while the encrypted receipt is loading", async () => {
    let revoked=false;
    mocks.query.mockImplementation(async()=>[{...row(),superseded:revoked}]);
    mocks.receipt.mockImplementationOnce(async()=>{
      await Promise.resolve();
      revoked=true;
      return ()=>true;
    });
    expect(await sendKitReply(sender,request,recipient,"https://example.invalid/kit")).toBe("suppressed");
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it("makes one direct bounded request without redirects", async () => {
    mocks.query.mockResolvedValue([row()]);
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => ({ messages: [{ id: "wamid.reply" }] }) });
    expect(await sendKitReply(sender, request, recipient, "https://example.invalid/kit")).toBe("accepted");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith("https://graph.facebook.com/v25.0/12345/messages", expect.objectContaining({ redirect: "error", method: "POST" }));
  });
  it("reports an ambiguous failure without retrying or leaking provider errors", async () => {
    mocks.query.mockResolvedValue([row()]);
    mocks.fetch.mockRejectedValue(new Error("synthetic sensitive detail"));
    await expect(sendKitReply(sender, request, recipient, "https://example.invalid/kit"))
      .rejects.toThrow("WhatsApp delivery outcome uncertain");
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});
