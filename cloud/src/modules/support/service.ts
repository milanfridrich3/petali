import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { parseMailbox } from '../../config/env';
import type { Logger } from '../../lib/logger';
import { MailError, type Mailer } from '../../lib/mailer';
import { supportNotificationEmail, type SupportAttachmentInfo, type SupportMessageView } from './notification';

// Support inbox (1.7.0 final improvements). The whole flow, and nothing more (no admin panel, no tickets):
//
//   a person writes to support@<domain>  ->  Resend Inbound receives it  ->  POST /v1/support/inbound/resend (signed webhook, routes.ts)
//   ->  this service: validate, STORE (database), fetch the full message and attachments from Resend, notify the owner by email  ->  the owner replies from
//   PowerShell (tools/support/Send-PetaliSupportReply.ps1).
//
// Reliability rules (each one has a test in test/support.test.ts):
//   * The row is written FIRST, from the webhook metadata alone. A failure afterwards (Resend's receiving API, an attachment download, the notification
//     email) can never lose the message; it only leaves the row in a state that the next webhook retry (or `npm run support:retry`) completes.
//   * resend_email_id is UNIQUE and a short lease (processing_until) is taken per message: Resend delivers webhooks at least once, so duplicates, retries and
//     two deliveries at the same moment never create a second row, a second copy of an attachment or a second notification (the notification also carries an
//     idempotency key, so even a crash between "sent" and "recorded" cannot mail twice within Resend's 24 h window).
//   * What decides the answer to Resend: `retry` (-> 503, Resend sends the event again later) only while something temporary is missing AND the attempt budget
//     is not used up; otherwise 200. A permanently broken message is therefore never retried forever.
//   * Nothing in a message is trusted. The sender is what the message CLAIMS (anyone can write any From); SPF/DKIM/DMARC as reported by Resend are kept and
//     shown in the notification. Bodies are stored as text and never rendered by any page. Attachment names are sanitised, executable and macro types are
//     never stored, size and count are capped, nothing serves attachments over HTTP.
//   * Mail from our own addresses is ignored (a loop between our automatic mails must be impossible); automatic mail (bounces, out-of-office) is stored but
//     does not notify; at most SUPPORT_NOTIFY_MAX_PER_HOUR notifications are sent per hour (the rest are stored and marked 'suppressed').
//   * Logs never contain a body, a subject, an address or a key.
const EVENT_TYPE = 'email.received';
const MAX_BODY_ATTEMPTS = 5; const MAX_NOTIFY_ATTEMPTS = 5; const LEASE_SECONDS = 90;
const MAX_TEXT = 200_000; const MAX_HTML = 400_000;
const FETCH_TIMEOUT_MS = 10_000; const DOWNLOAD_TIMEOUT_MS = 20_000;

const BLOCKED_EXT = /\.(exe|dll|bat|cmd|com|scr|msi|msp|js|jse|vbs|vbe|wsf|wsh|ps1|psm1|jar|lnk|hta|reg|cpl|iso|img|apk|app|dmg|pif|gadget|sh|bin|docm|xlsm|pptm|dotm|xlsb|chm|inf|url|scf)(\.|$)/i;
const BLOCKED_TYPE = /^(application\/(x-msdownload|x-msdos-program|x-dosexec|vnd\.microsoft\.portable-executable|x-sh|x-bat|x-msi|java-archive|x-apple-diskimage|vnd\.ms-.*macroenabled.*)|text\/x-shellscript)/i;

const AddressList = z.array(z.string().max(500)).max(50);
const AttachmentMeta = z.object({ id: z.string().min(1).max(200), filename: z.string().max(1000).nullish(), content_type: z.string().max(200).nullish(), content_disposition: z.string().max(100).nullish(), content_id: z.string().max(500).nullish(), size: z.number().int().nonnegative().nullish(), download_url: z.string().max(4000).nullish() });
const EventData = z.object({
  email_id: z.string().min(1).max(200).regex(/^[A-Za-z0-9._:-]+$/),
  from: z.string().min(1).max(1000), to: AddressList.default([]), cc: AddressList.nullish(), subject: z.string().max(2000).nullish(),
  message_id: z.string().max(998).nullish(), created_at: z.string().max(100).nullish(), attachments: z.array(AttachmentMeta).max(200).nullish(),
});
export const WebhookEvent = z.object({ type: z.string().max(100), data: z.unknown().optional() });
type EventDataT = z.infer<typeof EventData>;

export type SupportOutcome =
  | { status: 'processed' | 'duplicate' }
  | { status: 'ignored'; reason: 'event_type' | 'malformed' | 'recipient' | 'own_address' }
  | { status: 'retry' };

type Row = {
  id: string; resend_email_id: string; message_id: string | null; in_reply_to: string | null; references_header: string | null; from_address: string; from_name: string | null; reply_to: string | null;
  to_addresses: string[]; cc_addresses: string[]; subject: string; text_body: string | null; html_body: string | null; body_truncated: boolean; auth_summary: string | null; received_at: Date;
  body_status: 'pending' | 'complete' | 'failed'; body_attempts: number; notify_status: 'pending' | 'sent' | 'failed' | 'suppressed'; notify_attempts: number; headers: Record<string, string> | null;
};

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max) : '');
// "Name <a@b.c>" | "a@b.c" -> parts. Anything else is kept (cleaned) as the address text, so the row still shows what was claimed.
export function parseFrom(raw: string): { address: string; name: string | null; valid: boolean } {
  const text = clean(raw, 1000).trim();
  const m = /^(?:"((?:[^"\\]|\\.)*)"|([^<>"]*?))\s*<([^<>\s]+)>\s*$/.exec(text);       // "Doe, Jane" <a@b.c> | Jane <a@b.c> | <a@b.c>
  const box = parseMailbox(m ? (m[3] as string) : text);
  if (box) { const name = (m?.[1] ?? m?.[2] ?? '').replace(/\\(.)/g, '$1').trim(); return { address: box.address, name: name ? name.slice(0, 200) : null, valid: true }; }
  return { address: text.slice(0, 320) || '(unknown)', name: null, valid: false };
}
export function sanitizeFilename(raw: unknown): string {
  let n = clean(raw, 400).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').replace(/\.{2,}/g, '.').replace(/^[._ ]+/, '').trim().slice(0, 150);
  if (!n) n = 'attachment'; return n;
}
const stripHtml = (h: string): string => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
const headerValue = (h: Record<string, string> | null, name: string): string | null => { if (!h) return null; const k = Object.keys(h).find((x) => x.toLowerCase() === name); return k ? clean(h[k], 2000) : null; };
export function authSummary(h: Record<string, string> | null): string | null {
  const ar = headerValue(h, 'authentication-results'); const parts: string[] = [];
  if (ar) for (const k of ['spf', 'dkim', 'dmarc']) { const m = new RegExp(`\\b${k}=([a-z]+)`, 'i').exec(ar); if (m) parts.push(`${k}=${(m[1] as string).toLowerCase()}`); }
  if (!parts.length) { const spf = headerValue(h, 'received-spf'); const m = spf ? /^\s*([a-z]+)/i.exec(spf) : null; if (m) parts.push(`spf=${(m[1] as string).toLowerCase()}`); }
  return parts.length ? parts.join(' ') : null;
}
const normHeaders = (v: unknown): Record<string, string> | null => {
  const out: Record<string, string> = {};
  if (Array.isArray(v)) { for (const x of v.slice(0, 200)) if (x && typeof x === 'object' && typeof (x as any).name === 'string') out[clean((x as any).name, 100)] = clean(String((x as any).value ?? ''), 2000); }
  else if (v && typeof v === 'object') { for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 200)) out[clean(k, 100)] = clean(Array.isArray(val) ? val.join(', ') : String(val ?? ''), 2000); }
  return Object.keys(out).length ? out : null;
};
const isAutomatic = (h: Record<string, string> | null, from: string): boolean => {
  const auto = (headerValue(h, 'auto-submitted') ?? '').toLowerCase(); const prec = (headerValue(h, 'precedence') ?? '').toLowerCase();
  return (auto !== '' && auto !== 'no') || ['bulk', 'junk', 'list'].includes(prec) || /^(mailer-daemon|postmaster)@/i.test(from);
};

export type SupportService = ReturnType<typeof createSupportService>;
export function createSupportService(deps: { pool: Pool; config: Config; mailer: Mailer; log: Logger; fetchImpl?: typeof fetch; now?: () => number }) {
  const { pool, config, mailer, log } = deps; const fetchImpl = deps.fetchImpl ?? fetch; const cfg = config.support;
  const nowMs = (): number => (deps.now ? deps.now() : Date.now());
  const ownAddresses = (): Set<string> => new Set([cfg.address, parseMailbox(config.alex.from ?? '')?.address, parseMailbox(cfg.notifyFrom ?? '')?.address].filter((x): x is string => !!x));
  const acceptedRecipients = (): Set<string> => new Set([cfg.address, parseMailbox(config.alex.from ?? '')?.address].filter((x): x is string => !!x));

  async function api(path: string): Promise<{ ok: true; json: any } | { ok: false; status: number }> {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${config.email.apiUrl}${path}`, { signal: ctl.signal, headers: { authorization: `Bearer ${config.email.apiKey}`, 'user-agent': 'petali-cloud', accept: 'application/json' } });
      if (!res.ok) return { ok: false, status: res.status };
      return { ok: true, json: await res.json() };
    } catch { return { ok: false, status: 0 }; } finally { clearTimeout(timer); }
  }

  // ---- 1. the full message from Resend ----
  async function fetchBody(row: Row): Promise<{ ok: boolean; attachments: z.infer<typeof AttachmentMeta>[] }> {
    const r = await api(`/emails/receiving/${encodeURIComponent(row.resend_email_id)}`);
    if (!r.ok) { await pool.query("UPDATE support_messages SET body_attempts = body_attempts + 1, body_status = 'failed' WHERE id = $1", [row.id]); log.warn({ supportId: row.id, status: r.status }, 'support: could not fetch the received message'); return { ok: false, attachments: [] }; }
    const j = r.json as Record<string, unknown>;
    const text = typeof j['text'] === 'string' ? (j['text'] as string) : ''; const html = typeof j['html'] === 'string' ? (j['html'] as string) : '';
    const headers = normHeaders(j['headers']);
    const truncated = text.length > MAX_TEXT || html.length > MAX_HTML;
    const replyTo = Array.isArray(j['reply_to']) ? clean((j['reply_to'] as unknown[]).join(', '), 500) : clean(j['reply_to'], 500);
    const att = z.array(AttachmentMeta).max(200).safeParse(j['attachments']);
    await pool.query(
      `UPDATE support_messages SET text_body = $2, html_body = $3, body_truncated = $4, headers = $5, auth_summary = $6, reply_to = $7, in_reply_to = $8, references_header = $9,
         message_id = COALESCE(message_id, $10), body_attempts = body_attempts + 1 WHERE id = $1`,
      [row.id, clean(text, MAX_TEXT) || null, html ? html.slice(0, MAX_HTML) : null, truncated, headers ? JSON.stringify(headers) : null, authSummary(headers), replyTo || null, headerValue(headers, 'in-reply-to'), headerValue(headers, 'references'), headerValue(headers, 'message-id') ?? (typeof j['message_id'] === 'string' ? clean(j['message_id'], 998) : null)]);
    return { ok: true, attachments: att.success ? att.data : [] };
  }

  // ---- 2. attachments: record every one, store the safe ones within the limits ----
  async function downloadAttachment(emailId: string, a: { id: string; download_url?: string | null }): Promise<{ data: Buffer } | { error: 'too_large' | 'failed' }> {
    let url = a.download_url ?? null;
    if (!url) { const r = await api(`/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(a.id)}`); if (r.ok && typeof r.json?.download_url === 'string') url = r.json.download_url; }
    let u: URL | null = null; try { u = url ? new URL(url) : null; } catch { u = null; }
    if (!u || u.protocol !== 'https:' || /^(localhost|\[|\d+\.\d+\.\d+\.\d+$)/i.test(u.hostname)) return { error: 'failed' };      // only a public https host, never an address of ours
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetchImpl(u.toString(), { signal: ctl.signal, redirect: 'error' }); if (!res.ok || !res.body) return { error: 'failed' };
      const declared = Number(res.headers.get('content-length') ?? 0); if (declared > cfg.attachmentMaxBytes) { ctl.abort(); return { error: 'too_large' }; }
      const chunks: Buffer[] = []; let total = 0; const reader = res.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > cfg.attachmentMaxBytes) { ctl.abort(); return { error: 'too_large' }; } chunks.push(Buffer.from(value)); }
      return { data: Buffer.concat(chunks) };
    } catch { return { error: 'failed' }; } finally { clearTimeout(timer); }
  }

  // The attachments of a message are first RECORDED (status 'pending', metadata only) and only then is the body marked complete; each pending or previously failed one
  // is then downloaded when it is safe to. A retry works from these rows, so it never has to ask Resend for the list again.
  async function recordAttachments(row: Row, metas: z.infer<typeof AttachmentMeta>[]): Promise<Map<string, string>> {
    const urls = new Map<string, string>();
    for (const a of metas.slice(0, cfg.maxAttachments)) {
      if (a.download_url) urls.set(a.id, a.download_url);
      await pool.query(
        `INSERT INTO support_attachments (message_id, resend_attachment_id, filename, content_type, disposition, content_id, size_bytes, status, risky)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',false) ON CONFLICT (message_id, resend_attachment_id) DO NOTHING`,
        [row.id, a.id, sanitizeFilename(a.filename), clean(a.content_type, 200) || null, clean(a.content_disposition, 100) || null, clean(a.content_id, 500) || null, a.size ?? null]);
    }
    return urls;
  }

  async function processAttachments(row: Row, urls: Map<string, string>): Promise<boolean> {
    let allDone = true;
    const todo = (await pool.query("SELECT id, resend_attachment_id, filename, content_type, size_bytes FROM support_attachments WHERE message_id = $1 AND status IN ('pending','download_failed') ORDER BY created_at", [row.id])).rows as { id: string; resend_attachment_id: string; filename: string; content_type: string | null; size_bytes: number | null }[];
    for (const a of todo) {
      const risky = BLOCKED_EXT.test(a.filename) || (a.content_type !== null && BLOCKED_TYPE.test(a.content_type));
      let status: 'stored' | 'too_large' | 'blocked_type' | 'download_failed' = 'download_failed'; let data: Buffer | null = null;
      if (risky) status = 'blocked_type';
      else if (cfg.attachmentMaxBytes === 0 || (a.size_bytes ?? 0) > cfg.attachmentMaxBytes) status = 'too_large';
      else { const d = await downloadAttachment(row.resend_email_id, { id: a.resend_attachment_id, download_url: urls.get(a.resend_attachment_id) ?? null }); if ('data' in d) { status = 'stored'; data = d.data; } else status = d.error === 'too_large' ? 'too_large' : 'download_failed'; }
      if (status === 'download_failed') allDone = false;
      await pool.query('UPDATE support_attachments SET status = $2, data = $3, sha256 = $4, size_bytes = COALESCE($5, size_bytes), risky = $6 WHERE id = $1',
        [a.id, status, data, data ? createHash('sha256').update(data).digest('hex') : null, data ? data.length : null, risky]);
    }
    return allDone;
  }

  // ---- 3. the notification to the owner ----
  async function notify(row: Row): Promise<'sent' | 'suppressed' | 'failed' | 'skipped'> {
    if (row.notify_status === 'sent' || row.notify_status === 'suppressed' || row.notify_attempts >= MAX_NOTIFY_ATTEMPTS) return 'skipped';
    if (isAutomatic(row.headers, row.from_address)) { await pool.query("UPDATE support_messages SET notify_status = 'suppressed', notify_error = 'automatic_message' WHERE id = $1", [row.id]); return 'suppressed'; }
    const sentLastHour = Number((await pool.query("SELECT count(*) AS c FROM support_messages WHERE notify_status = 'sent' AND notified_at > now() - interval '1 hour'")).rows[0].c);
    if (sentLastHour >= cfg.notifyMaxPerHour) { await pool.query("UPDATE support_messages SET notify_status = 'suppressed', notify_error = 'hourly_limit' WHERE id = $1", [row.id]); log.warn({ supportId: row.id }, 'support: notification suppressed (hourly limit); the message is stored'); return 'suppressed'; }
    const atts = (await pool.query('SELECT id, filename, content_type, size_bytes, status, risky FROM support_attachments WHERE message_id = $1 ORDER BY created_at, filename', [row.id])).rows as SupportAttachmentInfo[];
    const view: SupportMessageView = { id: row.id, resendEmailId: row.resend_email_id, messageId: row.message_id, inReplyTo: row.in_reply_to, references: row.references_header, fromAddress: row.from_address, fromName: row.from_name, replyTo: row.reply_to, to: row.to_addresses, subject: row.subject, text: row.text_body, html: row.html_body, bodyComplete: row.body_status === 'complete', bodyTruncated: row.body_truncated, authSummary: row.auth_summary, receivedAt: row.received_at, supportAddress: cfg.address ?? '' };
    const mail = supportNotificationEmail(view, atts, stripHtml);
    try {
      await mailer.send({ to: cfg.notifyTo as string, from: cfg.notifyFrom ?? undefined as never, subject: mail.subject, text: mail.text, html: mail.html, idempotencyKey: `support-notify/${row.id}`, headers: { 'X-Petali-Support-Id': row.id } });
      await pool.query("UPDATE support_messages SET notify_status = 'sent', notified_at = now(), notify_attempts = notify_attempts + 1, notify_error = NULL WHERE id = $1", [row.id]);
      return 'sent';
    } catch (e) {
      const code = e instanceof MailError ? e.code : 'unknown'; const permanent = e instanceof MailError && e.code === 'provider_rejected' && (e.providerStatus ?? 0) >= 400 && (e.providerStatus ?? 0) < 500 && e.providerStatus !== 429;
      await pool.query("UPDATE support_messages SET notify_status = 'failed', notify_attempts = notify_attempts + $2, notify_error = $3 WHERE id = $1", [row.id, permanent ? MAX_NOTIFY_ATTEMPTS : 1, code]);
      log.error({ supportId: row.id, code, status: e instanceof MailError ? e.providerStatus : undefined }, 'support: the notification could not be sent; the message is stored');
      return 'failed';
    }
  }

  const getRow = async (id: string): Promise<Row> => (await pool.query('SELECT * FROM support_messages WHERE id = $1', [id])).rows[0] as Row;

  // The work that can be repeated safely: whatever is still missing for this message gets done. Returns true when nothing temporary is missing.
  async function complete(id: string): Promise<boolean> {
    let row = await getRow(id); let urls = new Map<string, string>();
    if (row.body_status !== 'complete' && row.body_attempts < MAX_BODY_ATTEMPTS) {
      const b = await fetchBody(row);
      if (b.ok) { urls = await recordAttachments(row, b.attachments); await pool.query("UPDATE support_messages SET body_status = 'complete' WHERE id = $1", [id]); }
      row = await getRow(id);
    }
    const attsDone = row.body_status === 'complete' ? await processAttachments(row, urls) : true;
    row = await getRow(id);
    const n = await notify(row); row = await getRow(id);
    const bodyOk = row.body_status === 'complete' || row.body_attempts >= MAX_BODY_ATTEMPTS;
    const notifyOk = n !== 'failed' || row.notify_attempts >= MAX_NOTIFY_ATTEMPTS;
    return bodyOk && attsDone && notifyOk;
  }

  // Resend (and `npm run support:retry`) call this with every event. Nothing here throws for a bad message; only an unexpected database failure does (-> 500 -> Resend retries).
  async function handleEvent(event: unknown): Promise<SupportOutcome> {
    const ev = WebhookEvent.safeParse(event);
    if (!ev.success) return { status: 'ignored', reason: 'malformed' };
    if (ev.data.type !== EVENT_TYPE) return { status: 'ignored', reason: 'event_type' };
    const d = EventData.safeParse(ev.data.data); if (!d.success) { log.warn({ issues: d.error.issues.length }, 'support: malformed email.received payload ignored'); return { status: 'ignored', reason: 'malformed' }; }
    const data: EventDataT = d.data; const from = parseFrom(data.from);
    const recipients = [...data.to, ...(data.cc ?? [])].map((x) => parseMailbox(x)?.address).filter((x): x is string => !!x);
    if (!recipients.some((r) => acceptedRecipients().has(r))) { log.info({ resendEmailId: data.email_id }, 'support: message for another address of the domain ignored'); return { status: 'ignored', reason: 'recipient' }; }
    if (ownAddresses().has(from.address)) return { status: 'ignored', reason: 'own_address' };       // our own mail coming back: never process it (no loops)

    const receivedAt = data.created_at && Number.isFinite(Date.parse(data.created_at)) ? new Date(data.created_at) : new Date(nowMs());
    const ins = await pool.query(
      `INSERT INTO support_messages (resend_email_id, message_id, from_address, from_name, to_addresses, cc_addresses, subject, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (resend_email_id) DO NOTHING RETURNING id`,
      [data.email_id, data.message_id ? clean(data.message_id, 998) : null, from.address, from.name, recipients.slice(0, 50), (data.cc ?? []).map((x) => parseMailbox(x)?.address).filter((x): x is string => !!x).slice(0, 50), clean(data.subject ?? '', 998).replace(/[\r\n]+/g, ' '), receivedAt]);
    const id: string = ins.rows[0] ? (ins.rows[0] as { id: string }).id : ((await pool.query('SELECT id FROM support_messages WHERE resend_email_id = $1', [data.email_id])).rows[0] as { id: string }).id;
    const fresh = ins.rows.length > 0;

    // The lease: only one delivery works on a message at a time.
    const lease = await pool.query("UPDATE support_messages SET processing_until = now() + make_interval(secs => $2) WHERE id = $1 AND (processing_until IS NULL OR processing_until < now()) RETURNING id", [id, LEASE_SECONDS]);
    if (!lease.rows.length) return { status: 'duplicate' };
    try {
      const before = await getRow(id);
      const finished = before.body_status === 'complete' && (before.notify_status === 'sent' || before.notify_status === 'suppressed' || before.notify_attempts >= MAX_NOTIFY_ATTEMPTS);
      const unfinishedAtts = Number((await pool.query("SELECT count(*) AS c FROM support_attachments WHERE message_id = $1 AND status IN ('pending','download_failed')", [id])).rows[0].c) > 0;
      if (!fresh && finished && !unfinishedAtts) return { status: 'duplicate' };
      const done = await complete(id);
      if (!done) return { status: 'retry' };
      return fresh || !finished ? { status: 'processed' } : { status: 'duplicate' };
    } finally { await pool.query('UPDATE support_messages SET processing_until = NULL WHERE id = $1', [id]).catch(() => undefined); }
  }

  // `npm run support:retry`: finishes every message that still has something missing (a failed body fetch or notification), for the owner to run by hand.
  async function retryPending(limit = 50): Promise<{ checked: number; completed: number }> {
    const rows = (await pool.query("SELECT id FROM support_messages WHERE (body_status <> 'complete' AND body_attempts < $2) OR EXISTS (SELECT 1 FROM support_attachments a WHERE a.message_id = support_messages.id AND a.status IN ('pending','download_failed')) OR (notify_status IN ('pending','failed') AND notify_attempts < $3) ORDER BY received_at LIMIT $1", [limit, MAX_BODY_ATTEMPTS, MAX_NOTIFY_ATTEMPTS])).rows as { id: string }[];
    let completed = 0; for (const r of rows) { if (await complete(r.id)) completed += 1; }
    return { checked: rows.length, completed };
  }

  return { handleEvent, retryPending };
}
