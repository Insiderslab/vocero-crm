import { readKitVerifier, requestPattern } from "./kit-receipt";
import { getSql } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { decryptSecret } from "@/lib/crypto";
import { graphPayloadOf } from "@/server/channels/whatsapp/send";

export type KitSender = {
  organizationId: string;
  accountId: string;
  phoneNumberId: string;
  businessPhone: string;
};

export type KitRecipient = { phone: string; messageId: string };

type Binding = {
  message_id: string;
  identity: string;
  contact_phone: string | null;
  display_phone: string | null;
  secret_cipher: string | null;
  secret_iv: string | null;
  secret_tag: string | null;
  created_ms: number | null;
  provider_ms: number | null;
  superseded: boolean;
};

/** Accept a telephone identity only. BSUIDs and extensions are never recipients. */
function phone(value: string | null): string | null {
  if (!value || !/^\+?[\d ()-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

function directReady(): boolean {
  const env = getEnv();
  // The signed webhook always verifies when META_APP_SECRET is present.
  // Deployment must additionally verify the dedicated channel's live ingress.
  return Boolean(env.META_APP_SECRET && !env.WAPI_BASE_URL &&
    env.META_GRAPH_BASE_URL === "https://graph.facebook.com" &&
    /^v\d+\.\d+$/.test(env.META_GRAPH_API_VERSION));
}

async function binding(sender: KitSender, request: string): Promise<Binding | null> {
  const business = phone(sender.businessPhone);
  if (!directReady() || !business || !sender.organizationId || !sender.accountId ||
      !/^\d+$/.test(sender.phoneNumberId) || !requestPattern.test(request)) return null;
  const sql = getSql();
  // Load proof first. The contact-wide opt-out query must be the last I/O
  // before handoff, even when a revocation arrives during file decryption.
  const verified=await readKitVerifier(sender);
  // The joins bind every row to the same organization and the pinned channel.
  // Check all inbound types and channels for later messages in either clock.
  const rows = await sql<Binding[]>`
    select m.wa_message_id as message_id, c.wa_identity as identity,
      c.phone as contact_phone, a.display_name as display_phone,
      a.secret_cipher, a.secret_iv, a.secret_tag,
      (extract(epoch from (m.created_at at time zone 'UTC')) * 1000)::float8 as created_ms,
      (extract(epoch from (m.wa_timestamp at time zone 'UTC')) * 1000)::float8 as provider_ms,
      exists (
        select 1 from message n
        join conversation other on other.id=n.conversation_id and other.organization_id=n.organization_id
        where n.organization_id=m.organization_id and other.contact_id=c.id
          and n.direction='in' and n.id<>m.id
          and (n.created_at is null or n.wa_timestamp is null
            or n.created_at >= m.created_at or n.wa_timestamp >= m.wa_timestamp)
      ) as superseded
    from message m
    join conversation v on v.id=m.conversation_id and v.organization_id=m.organization_id
    join contact c on c.id=v.contact_id and c.organization_id=v.organization_id
    join channel_account a on a.id=v.channel_account_id and a.organization_id=v.organization_id
    where m.organization_id=${sender.organizationId} and a.id=${sender.accountId}
      and a.channel='whatsapp' and a.external_account_id=${sender.phoneNumberId}
      and a.status='connected' and a.config->>'appDisconnectedAt' is null
      and v.is_test=false and c.archived_at is null
      and m.direction='in' and m.channel='whatsapp' and m.type='text' and m.text=${request}
      and m.wa_message_id like 'wamid.%' and m.wa_message_id=m.external_message_id
      and m.created_at > (now() at time zone 'UTC') - interval '1 hour'
      and m.wa_timestamp > (now() at time zone 'UTC') - interval '1 hour'
      and m.created_at <= (now() at time zone 'UTC')
      and m.wa_timestamp <= (now() at time zone 'UTC')
    limit 2`;
  if (rows.length !== 1) return null;
  const row = rows[0];
  const now = Date.now();
  if (!row || row.superseded || !/^wamid\.[^\s]+$/.test(row.message_id) ||
      !row.created_ms || !row.provider_ms || row.created_ms <= now - 3600000 ||
      row.provider_ms <= now - 3600000 || row.created_ms > now || row.provider_ms > now ||
      phone(row.display_phone) !== business || !phone(row.identity) ||
      phone(row.contact_phone) !== phone(row.identity) || !row.secret_cipher ||
      !row.secret_iv || !row.secret_tag) return null;
  if (!verified(row.message_id,phone(row.identity)!,request,row.provider_ms)) return null;
  return row;
}

export async function findKitRecipient(sender: KitSender, request: string): Promise<KitRecipient | null> {
  const row = await binding(sender, request);
  return row ? { phone: phone(row.identity)!, messageId: row.message_id } : null;
}

/** Candidate discovery only. Each result still requires the full binding check. */
export async function recentKitRequests(sender: KitSender): Promise<string[]> {
  if (!directReady() || !phone(sender.businessPhone) || !sender.organizationId ||
      !sender.accountId || !/^\d+$/.test(sender.phoneNumberId)) return [];
  const sql = getSql();
  const rows = await sql<{ text: string }[]>`
    select m.text from message m
    join conversation v on v.id=m.conversation_id and v.organization_id=m.organization_id
    join channel_account a on a.id=v.channel_account_id and a.organization_id=v.organization_id
    where m.organization_id=${sender.organizationId} and a.id=${sender.accountId}
      and a.channel='whatsapp' and a.external_account_id=${sender.phoneNumberId}
      and a.status='connected' and v.is_test=false and m.direction='in'
      and m.channel='whatsapp' and m.type='text'
      and m.created_at > (now() at time zone 'UTC') - interval '1 hour'
      and m.text ~ '^Quiero recibir por WhatsApp el kit de agencias de La Bambola[.] Código: [0-9a-f]{32}$'
    group by m.text order by max(m.created_at) desc, m.text limit 100`;
  return rows.map(r => r.text).filter(r => requestPattern.test(r));
}

export async function sendKitReply(
  sender: KitSender, request: string, recipient: KitRecipient, driveUrl: string
): Promise<"accepted" | "suppressed"> {
  const row = await binding(sender, request);
  if (!row || phone(row.identity) !== recipient.phone || row.message_id !== recipient.messageId)
    return "suppressed";
  const token = decryptSecret({ cipher: row.secret_cipher!, iv: row.secret_iv!, tag: row.secret_tag! });
  if (!token) return "suppressed";
  const env = getEnv();
  const payload = graphPayloadOf(recipient.phone, {
    kind: "text", text: `¡Te damos la bienvenida a La Bambola Morrocoy! Tu afiliación está activa. Aquí tienes el kit que solicitaste: ${driveUrl}`,
  });
  // graphRequest can route through Wapi and follows redirects. This narrow
  // transport uses the adapter's payload with a pinned official origin and
  // redirect rejection. Every error after handoff is treated as uncertain.
  try {
    const response = await fetch(`https://graph.facebook.com/${env.META_GRAPH_API_VERSION}/${sender.phoneNumberId}/messages`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json() as { messages?: { id?: string }[] };
    if (!response.ok || !/^wamid\.[^\s]+$/.test(body.messages?.[0]?.id ?? "")) throw new Error();
    return "accepted";
  } catch {
    throw new Error("WhatsApp delivery outcome uncertain");
  }
}
