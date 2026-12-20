import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { loadConfig } from '../src/config/env';
import { createLogger } from '../src/lib/logger';
import { createMailer, MailError, type MailMessage, type Mailer } from '../src/lib/mailer';
import { createTestEnv, type TestEnv } from './helpers';

// Public feedback: POST /v1/feedback -> email to SUPPORT_NOTIFY_TO through the shared Resend mailer. Resend is a stand-in (a recording Mailer); the HTTP layer,
// validation, rate limiting and configuration are the real ones.
const OWNER = 'owner-private-box@private.example';
const DOMAIN = 'alex.lives-in-the.cloud';
const mail = { EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 're_test_key_123456', EMAIL_API_URL: 'https://resend.test', ALEX_EMAIL_DOMAIN: DOMAIN, SUPPORT_NOTIFY_TO: OWNER, FEEDBACK_RATE_LIMIT_MAX: '1000' };   // the per-IP limit is tested on its own below
const good = (over: Record<string, unknown> = {}) => ({ type: 'bug', message: 'The CPU temperature does not show up on my laptop.', email: 'Reader@Example.com', source: 'website', elapsedMs: 9000, ...over });

type Rec = { sent: MailMessage[]; fail: null | (() => Error); mailer: Mailer };
function recorder(): Rec {
  const r: Rec = { sent: [], fail: null, mailer: null as unknown as Mailer };
  r.mailer = { configured: true, async send(m) { if (r.fail) throw r.fail(); r.sent.push(m); } };
  return r;
}
let n = 0; const unique = (base = 'Petali is great, here is feedback number') => `${base} ${++n} ${Math.random().toString(36).slice(2)}`;

describe('POST /v1/feedback: successful submissions', () => {
  let env: TestEnv; const rec = recorder();
  before(async () => { env = await createTestEnv(mail, { mailer: rec.mailer }); });
  after(async () => { await env.close(); });

  it('needs no sign-in, mails the private address from the canonical sender and sets Reply-To to the person', async () => {
    const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique('Bug report') }) });
    assert.equal(r.status, 200); assert.deepEqual(r.json, { status: 'sent' });
    assert.equal(rec.sent.length, 1);
    const m = rec.sent[0] as MailMessage;
    assert.equal(m.to, OWNER);
    assert.equal(m.from, `Petali Support <noreply@${DOMAIN}>`);
    assert.equal(m.replyTo, 'reader@example.com');
    assert.match(m.subject, /^\[Petali Feedback\] Bug: Bug report/);
    assert.ok(m.html.includes('reader@example.com') && m.text.includes('Bug report'));
    assert.ok(m.idempotencyKey && /^feedback\/[0-9a-f]{40}\/\d{8}$/.test(m.idempotencyKey));
  });
  it('the answer never contains the private address, the sender, a provider name or a key', async () => {
    const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique('Another one') }) });
    assert.equal(r.status, 200);
    for (const secret of [OWNER, 'private.example', 'noreply@', 're_test_key', 'resend']) assert.ok(!r.text.toLowerCase().includes(secret.toLowerCase()), secret);
  });
  it('the email address is optional: without one there is no Reply-To of the person', async () => {
    const before = rec.sent.length;
    const r = await env.call('POST', '/v1/feedback', { body: { type: 'idea', message: unique('An idea'), source: 'desktop', elapsedMs: 5000 } });
    assert.equal(r.status, 200); assert.equal(rec.sent.length, before + 1);
    const m = rec.sent[rec.sent.length - 1] as MailMessage;
    assert.equal(m.replyTo, undefined); assert.match(m.subject, /Idea:/); assert.ok(m.html.includes('Windows app'));
    const empty = await env.call('POST', '/v1/feedback', { body: good({ email: '', message: unique('Empty email') }) });
    assert.equal(empty.status, 200);
  });
  it('removes control and direction-override characters, escapes HTML and keeps the subject on one line', async () => {
    const before = rec.sent.length;
    const evil = `<script>alert(1)</script> <img src=x onerror=1>\u0000\u202e line\r\nBcc: attacker@evil.test\r\n\r\n\r\n\r\nend ${unique()}`;
    const r = await env.call('POST', '/v1/feedback', { body: good({ message: evil }) });
    assert.equal(r.status, 200);
    const m = rec.sent[before] as MailMessage;
    assert.ok(!m.html.includes('<script>') && !m.html.includes('<img src=x'));
    assert.ok(m.html.includes('&lt;script&gt;'));
    assert.ok(!/[\u0000\u202e]/.test(m.text) && !/[\r\n]/.test(m.subject));
    assert.ok(!/\n{3,}/.test(m.text.split('Message:')[1] ?? ''));
  });
  it('does not write the message, the address or the owner address to the logs', () => {
    const logs = env.logLines.join('');
    assert.ok(logs.includes('feedback email: sent'));
    for (const secret of ['Bug report', 'reader@example.com', 'Reader@Example.com', OWNER, 'CPU temperature']) assert.ok(!logs.includes(secret), secret);
  });
});

describe('POST /v1/feedback: invalid input', () => {
  let env: TestEnv; const rec = recorder();
  before(async () => { env = await createTestEnv(mail, { mailer: rec.mailer }); });
  after(async () => { await env.close(); });
  const bad = async (body: unknown, field?: string) => {
    const r = await env.call('POST', '/v1/feedback', { body });
    assert.equal(r.status, 400, r.text); assert.equal(r.json.error.code, 'validation_failed');
    if (field) assert.ok(r.json.error.details.fields.some((f: any) => f.field === field), r.text);
    assert.ok(!/at .*\.ts|node_modules|postgres|SELECT/i.test(r.text));
  };
  it('rejects a missing or unknown type, a missing time, and unknown fields (strict schema)', async () => {
    await bad({ message: unique(), elapsedMs: 9000 }, 'type');
    await bad(good({ type: 'complaint' }), 'type');
    await bad({ type: 'bug', message: unique() }, 'elapsedMs');
    await bad(good({ elapsedMs: -5 }), 'elapsedMs');
    await bad(good({ elapsedMs: 'fast' }), 'elapsedMs');
    await bad(good({ userId: 'someone', message: unique() }));
    await bad(good({ source: 'mars' }), 'source');
  });
  it('rejects a message that is empty, too short or too long, and says which field', async () => {
    await bad(good({ message: '' }), 'message');
    await bad(good({ message: '   short   ' }), 'message');
    await bad(good({ message: 'x'.repeat(4001) }), 'message');
    await bad(good({ message: 12345 }), 'message');
    const ok = await env.call('POST', '/v1/feedback', { body: good({ message: 'y'.repeat(4000) }) });
    assert.equal(ok.status, 200);
  });
  it('rejects an invalid email address, including header-injection attempts', async () => {
    for (const email of ['not-an-email', 'a@b', 'a b@example.com', 'x@example.com\r\nBcc: evil@evil.test', 'x@example.com, y@example.com', '<x@example.com>', `${'a'.repeat(70)}@example.com`]) await bad(good({ email, message: unique() }), 'email');
  });
  it('rejects a body that is not JSON, not an object, or too large', async () => {
    const a = await env.call('POST', '/v1/feedback', { raw: 'type=bug&message=hello', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(a.status, 400);
    const b = await env.call('POST', '/v1/feedback', { raw: '{"type":', headers: { 'content-type': 'application/json' } });
    assert.ok(b.status === 400 && !/SyntaxError|Unexpected token/.test(b.text));
    const c = await env.call('POST', '/v1/feedback', { body: [1, 2] });
    assert.equal(c.status, 400);
    const d = await env.call('POST', '/v1/feedback', { body: good({ message: 'z'.repeat(40_000) }) });
    assert.ok(d.status === 413 || d.status === 400, String(d.status));
  });
  it('only POST exists; nothing was mailed for any invalid request', async () => {
    assert.equal((await env.call('GET', '/v1/feedback')).status, 404);
    assert.equal((await env.call('PUT', '/v1/feedback', { body: good() })).status, 404);
    const before = rec.sent.length;
    await bad({}); assert.equal(rec.sent.length, before);
  });
});

describe('POST /v1/feedback: spam protection', () => {
  let env: TestEnv; const rec = recorder();
  before(async () => { env = await createTestEnv(mail, { mailer: rec.mailer }); });
  after(async () => { await env.close(); });
  it('a filled honeypot gets the normal answer but nothing is mailed', async () => {
    const r = await env.call('POST', '/v1/feedback', { body: good({ website: 'http://spam.example', message: unique() }) });
    assert.equal(r.status, 200); assert.deepEqual(r.json, { status: 'sent' }); assert.equal(rec.sent.length, 0);
  });
  it('a form sent faster than a person can type gets the normal answer but nothing is mailed', async () => {
    const r = await env.call('POST', '/v1/feedback', { body: good({ elapsedMs: 300, message: unique() }) });
    assert.equal(r.status, 200); assert.equal(rec.sent.length, 0);
    const slowEnough = await env.call('POST', '/v1/feedback', { body: good({ elapsedMs: 2500, message: unique() }) });
    assert.equal(slowEnough.status, 200); assert.equal(rec.sent.length, 1);
  });
  it('more than two links is refused with a clear message; two are fine', async () => {
    const spam = await env.call('POST', '/v1/feedback', { body: good({ message: `buy now http://a.example https://b.example www.c.example ${unique()}` }) });
    assert.equal(spam.status, 422); assert.equal(spam.json.error.code, 'feedback_too_many_links');
    const n = rec.sent.length;
    const ok = await env.call('POST', '/v1/feedback', { body: good({ message: `see https://a.example and https://b.example ${unique()}` }) });
    assert.equal(ok.status, 200); assert.equal(rec.sent.length, n + 1);
  });
  it('the same message sent again, also at the same moment, is mailed once', async () => {
    const message = unique('Duplicate check');
    const n = rec.sent.length;
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => env.call('POST', '/v1/feedback', { body: good({ message }) })));
    assert.deepEqual([a?.status, b?.status, c?.status], [200, 200, 200]);
    const again = await env.call('POST', '/v1/feedback', { body: good({ message }) });
    assert.equal(again.status, 200); assert.equal(rec.sent.length, n + 1);
    const different = await env.call('POST', '/v1/feedback', { body: good({ message: `${message} but different` }) });
    assert.equal(different.status, 200); assert.equal(rec.sent.length, n + 2);
  });
});

describe('POST /v1/feedback: rate limiting', () => {
  it('limits one IP per hour (FEEDBACK_RATE_LIMIT_MAX) with 429 and Retry-After, and mails nothing beyond it', async () => {
    const rec = recorder(); const env = await createTestEnv({ ...mail, FEEDBACK_RATE_LIMIT_MAX: '3' }, { mailer: rec.mailer });
    try {
      for (let i = 0; i < 3; i++) assert.equal((await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) })).status, 200);
      const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) });
      assert.equal(r.status, 429); assert.equal(r.json.error.code, 'rate_limited'); assert.ok(Number(r.headers.get('retry-after')) >= 1);
      assert.equal(rec.sent.length, 3);
    } finally { await env.close(); }
  });
  it('limits everybody together (FEEDBACK_MAX_PER_HOUR) with 503 feedback_busy, and recovers after an hour', async () => {
    const rec = recorder(); const env = await createTestEnv({ ...mail, FEEDBACK_MAX_PER_HOUR: '2' }, { mailer: rec.mailer });
    try {
      for (let i = 0; i < 2; i++) assert.equal((await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) })).status, 200);
      const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) });
      assert.equal(r.status, 503); assert.equal(r.json.error.code, 'feedback_busy'); assert.ok(r.headers.get('retry-after'));
      assert.equal(rec.sent.length, 2);
      env.clock.advance(61 * 60_000);
      assert.equal((await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) })).status, 200);
      assert.equal(rec.sent.length, 3);
    } finally { await env.close(); }
  });
});

describe('POST /v1/feedback: email delivery failures', () => {
  let env: TestEnv; const rec = recorder();
  before(async () => { env = await createTestEnv(mail, { mailer: rec.mailer }); });
  after(async () => { await env.close(); });
  const probe = 'secret-provider-detail-xyz';
  for (const [name, make] of [
    ['Resend unreachable', () => new MailError('provider_unreachable', probe)],
    ['Resend rejects the message (4xx)', () => new MailError('provider_rejected', probe, 422, 'validation_error', 'domain not verified')],
    ['Resend is down (5xx)', () => new MailError('provider_rejected', probe, 503)],
    ['an unexpected exception', () => new Error(probe)],
  ] as const) {
    it(`${name}: 503 feedback_delivery_failed, nothing leaks, the same text can be sent again later`, async () => {
      const message = unique('Delivery failure');
      rec.fail = make;
      const r = await env.call('POST', '/v1/feedback', { body: good({ message }) });
      assert.equal(r.status, 503); assert.equal(r.json.error.code, 'feedback_delivery_failed'); assert.ok(r.headers.get('retry-after'));
      for (const leak of [probe, 'domain not verified', 'validation_error', OWNER, 'resend.test']) assert.ok(!r.text.includes(leak), leak);
      assert.ok(!env.logLines.join('').includes(probe));
      rec.fail = null;
      const n = rec.sent.length;
      const retry = await env.call('POST', '/v1/feedback', { body: good({ message }) });
      assert.equal(retry.status, 200); assert.equal(rec.sent.length, n + 1, 'a failed attempt must not count as sent');
    });
  }
});

describe('POST /v1/feedback: not configured', () => {
  it('without a notification address: 503 feedback_unavailable, no internals, and invalid input is still reported as invalid', async () => {
    const rec = recorder(); const noTo = { ...mail } as Record<string, string>; delete noTo['SUPPORT_NOTIFY_TO'];
    const env = await createTestEnv(noTo, { mailer: rec.mailer });
    try {
      const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) });
      assert.equal(r.status, 503); assert.equal(r.json.error.code, 'feedback_unavailable');
      for (const leak of ['SUPPORT_NOTIFY_TO', 'EMAIL_API_KEY', 'RESEND', 're_test_key']) assert.ok(!r.text.toUpperCase().includes(leak.toUpperCase()), leak);
      assert.equal((await env.call('POST', '/v1/feedback', { body: { nope: 1 } })).status, 400);
      assert.equal(rec.sent.length, 0);
    } finally { await env.close(); }
  });
  it('with no email provider at all (the default): 503 feedback_unavailable', async () => {
    const env = await createTestEnv({});
    try {
      const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique() }) });
      assert.equal(r.status, 503); assert.equal(r.json.error.code, 'feedback_unavailable');
    } finally { await env.close(); }
  });
});

describe('POST /v1/feedback through the real Resend mailer (HTTP stand-in)', () => {
  it('sends one request to Resend with the canonical sender, the private recipient, Reply-To and an idempotency key; a Resend 5xx becomes 503', async () => {
    const calls: { url: string; init: any }[] = []; let status = 200;
    const fetchImpl = (async (url: any, init: any) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify(status === 200 ? { id: 'em_1' } : { statusCode: status, name: 'application_error', message: 'internal detail' }), { status, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
    const cfg = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost/db', JWT_ACCESS_SECRET: 'k3Jd8sLq0Zx7VbN2mQw9TgHy5RuPc1AeFo4Ki6Dj', ...mail } as any);
    const env = await createTestEnv({ ...mail, FEEDBACK_RATE_LIMIT_MAX: '1000' }, { mailer: createMailer(cfg.email, createLogger('error'), fetchImpl) });
    try {
      const r = await env.call('POST', '/v1/feedback', { body: good({ message: unique('Real mailer') }) });
      assert.equal(r.status, 200, r.text);
      assert.equal(calls.length, 1);
      const c = calls[0] as { url: string; init: any }; const body = JSON.parse(c.init.body);
      assert.equal(c.url, 'https://resend.test/emails');
      assert.match(String(c.init.headers['authorization'] ?? c.init.headers['Authorization']), /^Bearer re_test_key/);
      assert.equal(body.from, `Petali Support <noreply@${DOMAIN}>`);
      assert.deepEqual(body.to, [OWNER]);
      assert.equal(body.reply_to, 'reader@example.com');
      assert.ok(String(c.init.headers['idempotency-key'] ?? c.init.headers['Idempotency-Key'] ?? '').startsWith('feedback/'));
      status = 503;
      const fail = await env.call('POST', '/v1/feedback', { body: good({ message: unique('Resend down') }) });
      assert.equal(fail.status, 503); assert.equal(fail.json.error.code, 'feedback_delivery_failed'); assert.ok(!fail.text.includes('internal detail'));
    } finally { await env.close(); }
  });
});
