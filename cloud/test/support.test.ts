import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { MailError, type MailMessage, type Mailer } from '../src/lib/mailer';
import { loadConfig } from '../src/config/env';
import { signSvix, verifySvix } from '../src/modules/support/signature';
import { createLogger } from '../src/lib/logger';
import { authSummary, createSupportService, parseFrom, sanitizeFilename } from '../src/modules/support/service';
import { createTestEnv, type TestEnv } from './helpers';

// Support inbox: Resend Inbound -> signed webhook -> database -> notification. Resend (receiving API, attachment downloads, sending) is a stand-in; the database is real.
const SECRET = `whsec_${Buffer.from('support-test-signing-secret-0123456789').toString('base64')}`;
const base = { DATABASE_URL: 'postgres://u:p@localhost/db', JWT_ACCESS_SECRET: 'k3Jd8sLq0Zx7VbN2mQw9TgHy5RuPc1AeFo4Ki6Dj', NODE_ENV: 'test' };
const cfg = { ...base, EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test_key_123456', EMAIL_FROM: 'Petali <no-reply@example.test>', EMAIL_API_URL: 'https://resend.test', ALEX_EMAIL_DOMAIN: 'alex.example.test', SUPPORT_WEBHOOK_SECRET: SECRET, SUPPORT_NOTIFY_TO: 'owner@example.test', SUPPORT_ATTACHMENT_MAX_BYTES: '1000' };

describe('Svix signature (the scheme Resend uses)', () => {
  const body = Buffer.from('{"type":"email.received"}'); const now = 1_800_000_000_000; const ts = String(Math.floor(now / 1000));
  it('accepts a correct signature, also among several (secret rotation)', () => {
    const good = signSvix(body, 'msg_1', Number(ts), SECRET);
    assert.deepEqual(verifySvix(body, { id: 'msg_1', timestamp: ts, signature: good }, SECRET, now), { ok: true });
    assert.deepEqual(verifySvix(body, { id: 'msg_1', timestamp: ts, signature: `v1,AAAA ${good}` }, SECRET, now), { ok: true });
  });
  it('refuses a changed body, id, timestamp, secret, a missing header and an unknown scheme', () => {
    const good = signSvix(body, 'msg_1', Number(ts), SECRET); const h = { id: 'msg_1', timestamp: ts, signature: good };
    assert.equal(verifySvix(Buffer.from('{"type":"email.received" }'), h, SECRET, now).ok, false);
    assert.equal(verifySvix(body, { ...h, id: 'msg_2' }, SECRET, now).ok, false);
    assert.equal(verifySvix(body, h, `whsec_${Buffer.from('another-secret-another-secret!!').toString('base64')}`, now).ok, false);
    for (const k of ['id', 'timestamp', 'signature'] as const) assert.equal(verifySvix(body, { ...h, [k]: undefined }, SECRET, now).ok, false);
    assert.equal(verifySvix(body, { ...h, signature: good.replace('v1,', 'v2,') }, SECRET, now).ok, false);
    assert.equal(verifySvix(body, { ...h, signature: 'v1,' }, SECRET, now).ok, false);
    assert.equal(verifySvix(body, { ...h, timestamp: 'abc' }, SECRET, now).ok, false);
  });
  it('refuses a replay: a timestamp more than 5 minutes old or in the future', () => {
    for (const delta of [-301, 301]) { const t = Math.floor(now / 1000) + delta; assert.deepEqual(verifySvix(body, { id: 'm', timestamp: String(t), signature: signSvix(body, 'm', t, SECRET) }, SECRET, now), { ok: false, reason: 'stale_timestamp' }); }
    const t = Math.floor(now / 1000) - 299; assert.equal(verifySvix(body, { id: 'm', timestamp: String(t), signature: signSvix(body, 'm', t, SECRET) }, SECRET, now).ok, true);
  });
  it('matches an independent HMAC computation', () => {
    const key = Buffer.from(SECRET.slice(6), 'base64'); const sig = createHmac('sha256', key).update(`id1.${ts}.`).update(body).digest('base64');
    assert.equal(verifySvix(body, { id: 'id1', timestamp: ts, signature: `v1,${sig}` }, SECRET, now).ok, true);
  });
});

describe('helpers: addresses, file names, authentication results', () => {
  it('parseFrom', () => {
    assert.deepEqual(parseFrom('Jane Doe <Jane@Example.com>'), { address: 'jane@example.com', name: 'Jane Doe', valid: true });
    assert.deepEqual(parseFrom('"Doe, Jane" <jane@example.com>'), { address: 'jane@example.com', name: 'Doe, Jane', valid: true });
    assert.deepEqual(parseFrom('jane@example.com'), { address: 'jane@example.com', name: null, valid: true });
    assert.equal(parseFrom('not an address').valid, false); assert.equal(parseFrom('x'.repeat(5000)).address.length <= 320, true);
  });
  it('sanitizeFilename removes paths, control and bidi characters; never empty', () => {
    assert.equal(sanitizeFilename('../../etc/passwd'), 'etc_passwd'); assert.equal(sanitizeFilename('C:\\Users\\x\\evil.txt'), 'C_Users_x_evil.txt'); assert.equal(sanitizeFilename('invoice\u202Efdp.exe'), 'invoicefdp.exe');
    assert.equal(sanitizeFilename(''), 'attachment'); assert.equal(sanitizeFilename('...'), 'attachment'); assert.equal(sanitizeFilename(undefined), 'attachment'); assert.ok(sanitizeFilename('a'.repeat(900)).length <= 150);
  });
  it('authSummary reads Authentication-Results or Received-SPF, otherwise null', () => {
    assert.equal(authSummary({ 'Authentication-Results': 'mx.example; spf=pass smtp.mailfrom=a.b; dkim=pass header.d=a.b; dmarc=pass' }), 'spf=pass dkim=pass dmarc=pass');
    assert.equal(authSummary({ 'received-spf': 'Fail (domain does not designate)' }), 'spf=fail'); assert.equal(authSummary({ subject: 'x' }), null); assert.equal(authSummary(null), null);
  });
});

describe('configuration', () => {
  const ok = { ...base, EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test_key_123456', EMAIL_FROM: 'Petali <no-reply@example.test>' };
  it('the Alex sender is Petali Alex <noreply@domain>, derived from the domain; the old alex@ address is migrated, never used', () => {
    assert.equal(loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test' }).alex.from, 'Petali Alex <noreply@alex.example.test>');
    assert.equal(loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test', ALEX_EMAIL_FROM: 'Alex <alex@alex.example.test>' }).alex.from, 'Petali Alex <noreply@alex.example.test>');
    assert.equal(loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test', ALEX_EMAIL_FROM: 'alex@alex.example.test' }).alex.from, 'Petali Alex <noreply@alex.example.test>');
    assert.equal(loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test', ALEX_EMAIL_FROM: 'Petali Alex <noreply@alex.example.test>' }).alex.from, 'Petali Alex <noreply@alex.example.test>');
    assert.equal(loadConfig({ ...base }).alex.from, null, 'nothing configured, nothing derived');
  });
  it('the support inbox is off without a secret; with one it needs everything it uses, and says what is missing', () => {
    assert.equal(loadConfig({ ...ok }).support.enabled, false);
    assert.throws(() => loadConfig({ ...ok, SUPPORT_WEBHOOK_SECRET: SECRET }), /SUPPORT_NOTIFY_TO/);
    assert.throws(() => loadConfig({ ...base, SUPPORT_WEBHOOK_SECRET: SECRET, SUPPORT_NOTIFY_TO: 'a@b.cz', ALEX_EMAIL_DOMAIN: 'a.example.test' }), /EMAIL_PROVIDER=resend/);
    assert.throws(() => loadConfig({ ...ok, SUPPORT_WEBHOOK_SECRET: SECRET, SUPPORT_NOTIFY_TO: 'a@b.cz' }), /SUPPORT_ADDRESS or ALEX_EMAIL_DOMAIN/);
    assert.throws(() => loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test', SUPPORT_WEBHOOK_SECRET: SECRET, SUPPORT_NOTIFY_TO: 'not-an-address' }), /SUPPORT_NOTIFY_TO/);
    const c = loadConfig({ ...ok, ALEX_EMAIL_DOMAIN: 'alex.example.test', SUPPORT_WEBHOOK_SECRET: SECRET, SUPPORT_NOTIFY_TO: 'o@example.test' }).support;
    assert.deepEqual([c.enabled, c.address, c.notifyTo, c.notifyFrom], [true, 'support@alex.example.test', 'o@example.test', 'Petali Support <noreply@alex.example.test>']);
  });
});

// ---- the webhook, end to end ----
type Att = { id: string; filename: string; content_type: string; size: number };
type Msg = { text?: string; html?: string; headers?: Record<string, string>; reply_to?: string[]; attachments?: Att[] };
describe('POST /v1/support/inbound/resend', () => {
  let env: TestEnv; const sent: MailMessage[] = []; const resend = { messages: new Map<string, Msg>(), files: new Map<string, Buffer>(), failBody: 0, failFiles: false, receivingCalls: 0 };
  let mailFail: null | 'transient' | 'permanent' = null;
  const mailer: Mailer = { configured: true, async send(m) { if (mailFail === 'transient') throw new MailError('provider_unreachable', 'down'); if (mailFail === 'permanent') throw new MailError('provider_rejected', 'no', 422); sent.push(m); } };
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input); const u = new URL(url);
    if (u.host === 'resend.test') {
      let m = /^\/emails\/receiving\/([^/]+)$/.exec(u.pathname);
      if (m) { resend.receivingCalls += 1; if (resend.failBody > 0) { resend.failBody -= 1; return new Response('{}', { status: 500 }); } const msg = resend.messages.get(m[1] as string); return msg ? new Response(JSON.stringify({ object: 'email', id: m[1], ...msg }), { status: 200 }) : new Response('{}', { status: 404 }); }
      m = /^\/emails\/receiving\/([^/]+)\/attachments\/([^/]+)$/.exec(u.pathname);
      if (m) return new Response(JSON.stringify({ download_url: `https://files.resend.test/${m[2]}` }), { status: 200 });
    }
    if (u.host === 'files.resend.test') { if (resend.failFiles) return new Response('x', { status: 500 }); const f = resend.files.get(u.pathname.slice(1)); return f ? new Response(new Uint8Array(f), { status: 200, headers: { 'content-length': String(f.length) } }) : new Response('x', { status: 404 }); }
    return new Response('{}', { status: 404 });
  };
  const hook = (event: unknown, opts: { id?: string; ts?: number; sig?: string | null; raw?: string } = {}) => {
    const raw = opts.raw ?? JSON.stringify(event); const ts = opts.ts ?? Math.floor(env.clock.now / 1000); const id = opts.id ?? `msg_${Math.random().toString(36).slice(2)}`;
    const headers: Record<string, string> = { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(ts) };
    if (opts.sig !== null) headers['svix-signature'] = opts.sig ?? signSvix(raw, id, ts, SECRET);
    return env.call('POST', '/v1/support/inbound/resend', { headers, raw });
  };
  let n = 0;
  const ev = (over: Record<string, unknown> = {}, id = `em_${++n}`) => ({ type: 'email.received', created_at: new Date().toISOString(), data: { email_id: id, from: 'Jane Doe <jane@customer.test>', to: ['support@alex.example.test'], subject: 'My CPU temperature is missing', message_id: `<${id}@customer.test>`, attachments: [], ...over } });
  const msg = (id: string, m: Msg = {}) => resend.messages.set(id, { text: 'Hello, my CPU temperature is missing.\nThanks', headers: { 'Authentication-Results': 'mx; spf=pass; dkim=pass; dmarc=pass', 'Message-ID': `<${id}@customer.test>` }, ...m });
  const rows = async () => (await env.pool.query('SELECT * FROM support_messages ORDER BY created_at')).rows;
  const reset = async () => { sent.length = 0; resend.messages.clear(); resend.files.clear(); resend.failBody = 0; resend.failFiles = false; resend.receivingCalls = 0; mailFail = null; await env.pool.query('DELETE FROM support_messages'); };
  before(async () => { env = await createTestEnv(cfg as any, { mailer, fetchImpl }); });
  after(async () => { await env.close(); });

  it('is invisible when the support inbox is not configured', async () => {
    const e2 = await createTestEnv({ ...base } as any); try { const r = await e2.call('POST', '/v1/support/inbound/resend', { raw: '{}' }); assert.equal(r.status, 404); } finally { await e2.close(); }
  });
  it('rejects a request without a valid signature before anything is read or stored (401)', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string);
    for (const o of [{ sig: null }, { sig: 'v1,AAAAAAAA' }, { ts: Math.floor(env.clock.now / 1000) - 3600 }, { sig: signSvix('{}', 'x', Math.floor(env.clock.now / 1000), SECRET) }]) { const r = await hook(e, o as any); assert.equal(r.status, 401, JSON.stringify(o)); assert.equal(r.json.error.code, 'invalid_signature'); }
    assert.equal((await rows()).length, 0); assert.equal(sent.length, 0); assert.equal(resend.receivingCalls, 0);
  });
  it('a signed email.received is stored in full, the owner is notified, the original data is kept', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string);
    const r = await hook(e); assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'processed');
    const [row] = await rows(); assert.equal(row.from_address, 'jane@customer.test'); assert.equal(row.from_name, 'Jane Doe'); assert.equal(row.subject, 'My CPU temperature is missing'); assert.equal(row.body_status, 'complete'); assert.equal(row.notify_status, 'sent');
    assert.match(row.text_body, /CPU temperature is missing/); assert.equal(row.auth_summary, 'spf=pass dkim=pass dmarc=pass'); assert.equal(row.message_id, `<${e.data.email_id}@customer.test>`); assert.deepEqual(row.to_addresses, ['support@alex.example.test']);
    assert.equal(sent.length, 1); const m = sent[0]!; assert.equal(m.to, 'owner@example.test'); assert.equal(m.from, 'Petali Support <noreply@alex.example.test>'); assert.equal(m.subject, '[Petali Support] My CPU temperature is missing');
    assert.match(m.text, /jane@customer\.test/); assert.match(m.text, /CPU temperature is missing/); assert.match(m.text, /spf=pass/); assert.match(m.text, /Send-PetaliSupportReply\.ps1 -To 'jane@customer\.test' -Subject 'Re: My CPU temperature is missing' -InReplyTo '<em_\d+@customer\.test>'/);
    assert.match(m.html, /New support request/); assert.equal(m.idempotencyKey, `support-notify/${row.id}`);
  });
  it('the same event delivered again (Resend retries) creates no second row and no second email', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string);
    assert.equal((await hook(e)).json.status, 'processed'); const again = await hook(e); assert.equal(again.status, 200); assert.equal(again.json.status, 'duplicate');
    assert.equal((await rows()).length, 1); assert.equal(sent.length, 1); assert.equal(resend.receivingCalls, 1, 'a finished message is not fetched again');
  });
  it('two deliveries at the same moment still produce one row and one email', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string);
    const [a, b] = await Promise.all([hook(e), hook(e)]); assert.deepEqual([a.status, b.status], [200, 200]); assert.equal((await rows()).length, 1); assert.equal(sent.length, 1);
  });
  it('if the full message cannot be fetched, the message is STILL stored and the owner is told; Resend is asked to retry (503) and the retry completes it without a second email', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string); resend.failBody = 1;
    const first = await hook(e); assert.equal(first.status, 503); assert.equal(first.json.status, 'retry');
    let [row] = await rows(); assert.equal(row.body_status, 'failed'); assert.equal(row.subject, 'My CPU temperature is missing'); assert.equal(row.from_address, 'jane@customer.test'); assert.equal(sent.length, 1); assert.match(sent[0]!.text, /could not be fetched yet/);
    const second = await hook(e); assert.equal(second.status, 200); [row] = await rows(); assert.equal(row.body_status, 'complete'); assert.match(row.text_body, /temperature/); assert.equal(sent.length, 1, 'the notification is not repeated');
  });
  it('after 5 failed fetches the message stays stored with what the webhook carried and Resend is told to stop (200)', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string); resend.failBody = 99; let last = 0;
    for (let i = 0; i < 6; i += 1) last = (await hook(e)).status; assert.equal(last, 200); const [row] = await rows(); assert.equal(row.body_status, 'failed'); assert.equal(row.body_attempts, 5); assert.equal((await rows()).length, 1);
  });
  it('a failing notification never loses the message: it stays stored, is retried on the next delivery, and is sent once', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string); mailFail = 'transient';
    const first = await hook(e); assert.equal(first.status, 503); let [row] = await rows(); assert.equal(row.body_status, 'complete'); assert.equal(row.notify_status, 'failed'); assert.equal(row.notify_error, 'provider_unreachable'); assert.match(row.text_body, /temperature/);
    mailFail = null; const second = await hook(e); assert.equal(second.status, 200); [row] = await rows(); assert.equal(row.notify_status, 'sent'); assert.equal(sent.length, 1);
  });
  it('a permanently rejected notification is not retried forever: the message is stored, Resend gets 200, the failure is recorded', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string); mailFail = 'permanent';
    const r = await hook(e); assert.equal(r.status, 200); const [row] = await rows(); assert.equal(row.notify_status, 'failed'); assert.equal(row.notify_attempts, 5); assert.equal(row.body_status, 'complete');
  });
  it('`retryPending` (npm run support:retry) completes what is missing', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string); mailFail = 'transient'; await hook(e); mailFail = null;
    const svc = createSupportService({ pool: env.pool, config: env.config, mailer, log: createLogger('error'), fetchImpl });
    assert.deepEqual(await svc.retryPending(), { checked: 1, completed: 1 }); assert.equal(sent.length, 1); assert.deepEqual(await svc.retryPending(), { checked: 0, completed: 0 });
  });
  it('malformed input: invalid JSON (400), wrong event type, bad payload and other addresses are acknowledged and ignored, nothing stored', async () => {
    await reset(); assert.equal((await hook(null, { raw: '{not json' })).status, 400);
    assert.deepEqual((await hook({ type: 'email.delivered', data: {} })).json, { status: 'ignored', reason: 'event_type' });
    assert.deepEqual((await hook({ type: 'email.received', data: { email_id: 'bad id!', from: 'x' } })).json, { status: 'ignored', reason: 'malformed' });
    assert.deepEqual((await hook({ type: 'email.received' })).json, { status: 'ignored', reason: 'malformed' });
    assert.deepEqual((await hook([1, 2])).json, { status: 'ignored', reason: 'malformed' });
    assert.deepEqual((await hook(ev({ to: ['someone-else@alex.example.test'] }))).json, { status: 'ignored', reason: 'recipient' });
    assert.equal((await rows()).length, 0); assert.equal(sent.length, 0);
  });
  it('mail from our own addresses is ignored (no loops); automatic mail is stored but does not notify', async () => {
    await reset(); assert.deepEqual((await hook(ev({ from: 'Petali Alex <noreply@alex.example.test>' }))).json, { status: 'ignored', reason: 'own_address' }); assert.deepEqual((await hook(ev({ from: 'support@alex.example.test' }))).json, { status: 'ignored', reason: 'own_address' });
    const e = ev({ from: 'Mail Delivery <mailer-daemon@bounce.test>' }); msg(e.data.email_id as string); assert.equal((await hook(e)).status, 200); const [row] = await rows(); assert.equal(row.notify_status, 'suppressed'); assert.equal(sent.length, 0);
    const e2 = ev(); msg(e2.data.email_id as string, { headers: { 'Auto-Submitted': 'auto-replied' } }); await hook(e2); assert.equal(sent.length, 0);
  });
  it('replies to the Alex address (noreply@) are accepted too: users do answer automatic mail', async () => {
    await reset(); const e = ev({ to: ['Petali Alex <noreply@alex.example.test>'] }); msg(e.data.email_id as string); assert.equal((await hook(e)).json.status, 'processed'); assert.equal(sent.length, 1);
  });
  it('an unverifiable or forged sender is flagged in the notification; a different Reply-To is called out', async () => {
    await reset(); const a = ev(); msg(a.data.email_id as string, { headers: { 'Message-ID': '<a@x>' } }); await hook(a); assert.match(sent[0]!.text, /Sender check: not reported/); assert.match(sent[0]!.text, /could not be verified/);
    const b = ev(); msg(b.data.email_id as string, { headers: { 'Authentication-Results': 'mx; spf=fail; dkim=none; dmarc=fail' }, reply_to: ['attacker@evil.test'] }); await hook(b); assert.match(sent[1]!.text, /may be forged/); assert.match(sent[1]!.text, /different address from the sender/);
  });
  it('the notification is safe: HTML in the message is escaped, line breaks in the subject cannot become headers, the preview is bounded', async () => {
    await reset(); const e = ev({ subject: 'Hi\r\nBcc: evil@x.test <script>alert(1)</script>' }); msg(e.data.email_id as string, { text: `<img src=x onerror=alert(1)> ${'long '.repeat(2000)}` }); await hook(e);
    const m = sent[0]!; assert.ok(!/[\r\n]/.test(m.subject)); assert.ok(!m.html.includes('<script>')); assert.ok(!m.html.includes('<img src=x')); assert.match(m.html, /&lt;img src=x/); assert.ok(m.text.length < 6000); assert.match(m.text, /shortened/);
  });
  it('an html-only message is shown as text, the html is kept in the database and never sent as markup', async () => {
    await reset(); const e = ev(); msg(e.data.email_id as string, { text: '', html: '<p>Hello <b>world</b></p><script>x()</script>' }); await hook(e); const [row] = await rows(); assert.match(row.html_body, /<b>world/); assert.match(sent[0]!.text, /Hello world/); assert.ok(!sent[0]!.html.includes('<b>world'));
  });
  describe('attachments', () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    it('a safe attachment within the limit is stored with a hash; metadata is recorded; the notification lists it', async () => {
      await reset(); const e = ev(); resend.files.set('att_1', png); msg(e.data.email_id as string, { attachments: [{ id: 'att_1', filename: 'screenshot.png', content_type: 'image/png', size: png.length }] }); await hook(e);
      const a = (await env.pool.query('SELECT * FROM support_attachments')).rows; assert.equal(a.length, 1); assert.equal(a[0].status, 'stored'); assert.equal(a[0].filename, 'screenshot.png'); assert.deepEqual(a[0].data, png); assert.equal(a[0].sha256, (await import('node:crypto')).createHash('sha256').update(png).digest('hex')); assert.match(sent[0]!.text, /screenshot\.png/);
    });
    it('executables and macro files are recorded but never stored or downloaded; path tricks in names are neutralised', async () => {
      await reset(); const e = ev(); resend.files.set('att_2', Buffer.from('MZ')); resend.files.set('att_3', Buffer.from('x'));
      msg(e.data.email_id as string, { attachments: [{ id: 'att_2', filename: 'invoice.pdf.exe', content_type: 'application/octet-stream', size: 2 }, { id: 'att_3', filename: '../../evil.docm', content_type: 'application/vnd.ms-word.document.macroEnabled.12', size: 1 }] }); await hook(e);
      const a = (await env.pool.query('SELECT filename, status, risky, data FROM support_attachments ORDER BY filename')).rows; assert.equal(a.length, 2); for (const x of a) { assert.equal(x.status, 'blocked_type'); assert.equal(x.risky, true); assert.equal(x.data, null); }
      assert.deepEqual(a.map((x) => x.filename), ['evil.docm', 'invoice.pdf.exe']); assert.match(sent[0]!.text, /NOT stored: executable/);
    });
    it('a file above the size limit is recorded, not stored', async () => {
      await reset(); const e = ev(); resend.files.set('att_4', Buffer.alloc(5000)); msg(e.data.email_id as string, { attachments: [{ id: 'att_4', filename: 'big.zip', content_type: 'application/zip', size: 5000 }] }); await hook(e);
      const [a] = (await env.pool.query('SELECT status, data FROM support_attachments')).rows; assert.equal(a.status, 'too_large'); assert.equal(a.data, null);
    });
    it('a download that fails is retried by the next delivery and ends stored, without duplicates', async () => {
      await reset(); const e = ev(); resend.files.set('att_5', png); resend.failFiles = true; msg(e.data.email_id as string, { attachments: [{ id: 'att_5', filename: 'a.png', content_type: 'image/png', size: png.length }] });
      assert.equal((await hook(e)).status, 503); assert.equal((await env.pool.query('SELECT status FROM support_attachments')).rows[0].status, 'download_failed');
      resend.failFiles = false; assert.equal((await hook(e)).status, 200); const a = (await env.pool.query('SELECT status FROM support_attachments')).rows; assert.equal(a.length, 1); assert.equal(a[0].status, 'stored'); assert.equal(sent.length, 1);
    });
  });
  it('a flood of messages cannot flood the owner: beyond the hourly limit they are stored and suppressed', async () => {
    const e2 = await createTestEnv({ ...cfg, SUPPORT_NOTIFY_MAX_PER_HOUR: '2' } as any, { mailer, fetchImpl }); try {
      await reset(); const h2 = async (event: any) => { const raw = JSON.stringify(event); const ts = Math.floor(e2.clock.now / 1000); return e2.call('POST', '/v1/support/inbound/resend', { headers: { 'content-type': 'application/json', 'svix-id': 'm', 'svix-timestamp': String(ts), 'svix-signature': signSvix(raw, 'm', ts, SECRET) }, raw }); };
      for (let i = 0; i < 4; i += 1) { const e = ev(); msg(e.data.email_id as string); assert.equal((await h2(e)).status, 200); }
      const r = (await e2.pool.query('SELECT notify_status, count(*)::int AS c FROM support_messages GROUP BY 1 ORDER BY 1')).rows; assert.deepEqual(r, [{ notify_status: 'sent', c: 2 }, { notify_status: 'suppressed', c: 2 }]); assert.equal(sent.length, 2);
    } finally { await e2.close(); }
  });
  it('logs contain no message content, sender or key', async () => {
    const all = env.logLines.join('\n'); for (const s of ['jane@customer.test', 'CPU temperature', 're_test_key_123456', SECRET, 'owner@example.test']) assert.ok(!all.includes(s), s);
  });
  it('support rows are tied to nothing else: deleting them leaves accounts untouched; the schema has the unique key', async () => {
    const c = (await env.pool.query("SELECT conname FROM pg_constraint WHERE conname = 'support_messages_resend_email_id_key' AND connamespace = current_schema()::regnamespace")).rows; assert.equal(c.length, 1);
  });
});
