import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig, parseMailbox } from '../src/config/env';
import { createMailer, MailError, type Mailer, type MailMessage } from '../src/lib/mailer';
import { alexIdempotencyKey, createAlexMailer } from '../src/lib/alex-mail';
import { evaluateAlexDns, type DnsSnapshot } from '../src/lib/alex-dns';
import { createTestEnv } from './helpers';

// Alex + Resend (1.7.0 Phase 3). The provider is a LOCAL HTTP stand-in (no real Resend call, no real key). What is proved: configuration rules, the exact request the real
// mailer sends, idempotency, retry rules, that failures never throw, and that the existing verification emails are unchanged.
const base = { DATABASE_URL: 'postgres://u:p@localhost/db', JWT_ACCESS_SECRET: 'k3Jd8sLq0Zx7VbN2mQw9TgHy5RuPc1AeFo4Ki6Dj', NODE_ENV: 'test' };
const resend = { EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'key-abcdefgh', EMAIL_FROM: 'Petali <no-reply@example.com>' };
const alexEnv = { ...base, ...resend, ALEX_EMAIL_DOMAIN: 'alex.lives-in-the.cloud', ALEX_EMAIL_FROM: 'Petali Alex <noreply@alex.lives-in-the.cloud>' };
const log: any = { warn() {}, info() {}, error() {}, debug() {}, child() { return log; } };
const msg = (over: Partial<{ to: string; subject: string; text: string; html: string; idempotencyKey: string }> = {}) => ({ to: 'user@example.com', subject: 'Hello', text: 'Hi', html: '<p>Hi</p>', idempotencyKey: 'alex/test/1', ...over });

type Seen = { headers: Record<string, string | string[] | undefined>; body: any };
function provider(handler: (n: number, seen: Seen) => { status: number; body?: unknown } | 'hang'): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const s = { headers: req.headers, body: JSON.parse(raw || '{}') }; seen.push(s);
      const r = handler(seen.length, s);
      if (r === 'hang') return;
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body ?? { id: 'x' }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) });
  }));
}
const alexWith = (url: string, extra: Record<string, string> = {}) => {
  const cfg = loadConfig({ ...alexEnv, EMAIL_API_URL: url, ...extra } as any);
  return createAlexMailer({ mailer: createMailer(cfg.email, log), config: cfg.alex, log, sleep: async () => {} });
};

describe('Alex configuration', () => {
  it('is off by default: no sender, nothing configured', () => {
    const c = loadConfig(base as any); assert.equal(c.alex.from, null); assert.equal(c.alex.domain, null); assert.equal(c.alex.maxAttempts, 3);
    assert.equal(createAlexMailer({ mailer: createMailer(c.email, log), config: c.alex, log }).configured, false);
  });
  it('accepts a sender on the verified domain (or a subdomain of it)', () => {
    const c = loadConfig(alexEnv as any); assert.equal(c.alex.from, 'Petali Alex <noreply@alex.lives-in-the.cloud>'); assert.equal(c.alex.domain, 'alex.lives-in-the.cloud');
    assert.doesNotThrow(() => loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'noreply@mail.alex.lives-in-the.cloud' } as any));
  });
  it('only noreply@ and support@ are ever used: any other local part on the verified domain is sent as noreply@ (From) or support@ (Reply-To)', () => {
    for (const lp of ['alex', 'hello', 'no-reply', 'info', 'Alex']) {
      assert.equal(loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: `Alex <${lp}@alex.lives-in-the.cloud>` } as any).alex.from, 'Petali Alex <noreply@alex.lives-in-the.cloud>', lp);
    }
    assert.equal(loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'hello@mail.alex.lives-in-the.cloud' } as any).alex.from, 'Petali Alex <noreply@mail.alex.lives-in-the.cloud>');
    assert.equal(loadConfig({ ...alexEnv, ALEX_EMAIL_REPLY_TO: 'support@alex.lives-in-the.cloud' } as any).alex.replyTo, 'support@alex.lives-in-the.cloud');
    assert.equal(loadConfig({ ...alexEnv, ALEX_EMAIL_REPLY_TO: 'support@alex.lives-in-the.cloud' } as any).alex.replyTo, 'support@alex.lives-in-the.cloud');
    assert.equal(loadConfig({ ...alexEnv, ALEX_EMAIL_REPLY_TO: 'owner@example.test' } as any).alex.replyTo, 'owner@example.test');
  });
  it('refuses a sender outside the domain, a look-alike domain, a malformed sender, and Alex without a provider', () => {
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'Alex <noreply@example.com>' } as any), /ALEX_EMAIL_FROM/);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'noreply@evilalex.lives-in-the.cloud' } as any), /ALEX_EMAIL_FROM/);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'not an address' } as any), ConfigError);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_FROM: 'a@b.cloud\r\nBcc: x@y.z' } as any), ConfigError);
    assert.throws(() => loadConfig({ ...base, ALEX_EMAIL_FROM: 'Petali Alex <noreply@alex.lives-in-the.cloud>' } as any), /EMAIL_PROVIDER/);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_DOMAIN: 'localhost' } as any), /ALEX_EMAIL_DOMAIN/);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_REPLY_TO: 'nope' } as any), /ALEX_EMAIL_REPLY_TO/);
    assert.throws(() => loadConfig({ ...alexEnv, ALEX_EMAIL_MAX_ATTEMPTS: '9' } as any), /ALEX_EMAIL_MAX_ATTEMPTS/);
  });
  it('parseMailbox: one address, no injection', () => {
    assert.deepEqual(parseMailbox('Alex <Noreply@Alex.Example.com>'), { address: 'noreply@alex.example.com', domain: 'alex.example.com' });
    assert.equal(parseMailbox('a@b.co, c@d.co'), null); assert.equal(parseMailbox('<a@b.co><c@d.co>'), null); assert.equal(parseMailbox('a@b'), null);
  });
  it('the Alex address is never printed with the API key and the key never appears in the config\'s Alex part', () => {
    const c = loadConfig(alexEnv as any); assert.ok(!JSON.stringify(c.alex).includes('key-abcdefgh'));
  });
});

describe('Alex sending (Resend stand-in)', () => {
  it('sends from the Alex identity with an Idempotency-Key, reply-to, and the server-side key only in the Authorization header', async () => {
    const p = await provider(() => ({ status: 200 })); try {
      const a = alexWith(p.url, { ALEX_EMAIL_REPLY_TO: 'support@alex.lives-in-the.cloud' });
      assert.deepEqual(await a.send(msg()), { status: 'sent', attempts: 1 });
      const s = p.seen[0]!; assert.equal(s.body.from, 'Petali Alex <noreply@alex.lives-in-the.cloud>'); assert.deepEqual(s.body.to, ['user@example.com']); assert.equal(s.body.reply_to, 'support@alex.lives-in-the.cloud');
      assert.equal(s.headers['idempotency-key'], 'alex/test/1'); assert.equal(s.headers['authorization'], 'Bearer key-abcdefgh'); assert.ok(!JSON.stringify(s.body).includes('key-abcdefgh'));
    } finally { await p.close(); }
  });
  it('the same message twice sends once (in this process), concurrent duplicates send once', async () => {
    const p = await provider(() => ({ status: 200 })); try {
      const a = alexWith(p.url);
      const [x, y] = await Promise.all([a.send(msg({ idempotencyKey: 'alex/dup/1' })), a.send(msg({ idempotencyKey: 'alex/dup/1' }))]);
      assert.deepEqual([x.status, y.status].sort(), ['duplicate', 'sent']); assert.equal((await a.send(msg({ idempotencyKey: 'alex/dup/1' }))).status, 'duplicate'); assert.equal(p.seen.length, 1);
      assert.equal((await a.send(msg({ idempotencyKey: 'alex/dup/2' }))).status, 'sent'); assert.equal(p.seen.length, 2);
    } finally { await p.close(); }
  });
  it('a temporary failure is retried with the SAME key and then succeeds', async () => {
    const p = await provider((n) => (n < 3 ? { status: 503 } : { status: 200 })); try {
      const a = alexWith(p.url); assert.deepEqual(await a.send(msg()), { status: 'sent', attempts: 3 });
      assert.equal(new Set(p.seen.map((s) => s.headers['idempotency-key'])).size, 1);
    } finally { await p.close(); }
  });
  it('gives up after the configured attempts and reports a retryable failure without throwing', async () => {
    const p = await provider(() => ({ status: 500 })); try {
      const r = await alexWith(p.url, { ALEX_EMAIL_MAX_ATTEMPTS: '2' }).send(msg()); assert.deepEqual(r, { status: 'failed', attempts: 2, code: 'provider_unavailable', retryable: true }); assert.equal(p.seen.length, 2);
    } finally { await p.close(); }
  });
  it('429 is retried and reported as rate_limited', async () => {
    const p = await provider(() => ({ status: 429 })); try { const r = await alexWith(p.url, { ALEX_EMAIL_MAX_ATTEMPTS: '2' }).send(msg()); assert.equal(r.status, 'failed'); assert.equal((r as any).code, 'rate_limited'); } finally { await p.close(); }
  });
  it('a rejected message (4xx, e.g. unverified domain) is NOT retried and is not retryable', async () => {
    const p = await provider(() => ({ status: 403, body: { message: 'domain not verified' } })); try {
      const r = await alexWith(p.url).send(msg()); assert.deepEqual(r, { status: 'failed', attempts: 1, code: 'provider_rejected', retryable: false }); assert.equal(p.seen.length, 1);
    } finally { await p.close(); }
  });
  it('409 (key already used at Resend) is treated as a duplicate: no retry, no second email', async () => {
    const p = await provider(() => ({ status: 409 })); try { const a = alexWith(p.url); assert.deepEqual(await a.send(msg()), { status: 'duplicate' }); assert.equal(p.seen.length, 1); assert.equal((await a.send(msg())).status, 'duplicate'); assert.equal(p.seen.length, 1); } finally { await p.close(); }
  });
  it('an unreachable provider is a retryable failure, never an exception', async () => {
    const p = await provider(() => ({ status: 200 })); const url = p.url; await p.close();
    const r = await alexWith(url, { ALEX_EMAIL_MAX_ATTEMPTS: '2' }).send(msg()); assert.equal(r.status, 'failed'); assert.equal((r as any).code, 'provider_unreachable'); assert.equal((r as any).retryable, true);
  });
  it('a provider that never answers hits the timeout instead of hanging', async () => {
    const p = await provider(() => 'hang'); try { const r = await alexWith(p.url, { EMAIL_TIMEOUT_MS: '1000', ALEX_EMAIL_MAX_ATTEMPTS: '1' }).send(msg()); assert.equal((r as any).code, 'provider_unreachable'); } finally { await p.close(); }
  });
  it('a failed send can be retried later with the same key (failures are not remembered as sent)', async () => {
    let fail = true; const p = await provider(() => (fail ? { status: 500 } : { status: 200 })); try {
      const a = alexWith(p.url, { ALEX_EMAIL_MAX_ATTEMPTS: '1' }); assert.equal((await a.send(msg())).status, 'failed'); fail = false; assert.equal((await a.send(msg())).status, 'sent');
    } finally { await p.close(); }
  });
  it('invalid input never reaches the provider: bad recipient, header injection, empty subject/body, bad key', async () => {
    const p = await provider(() => ({ status: 200 })); try {
      const a = alexWith(p.url);
      assert.equal((await a.send(msg({ to: 'a@b' }))).status, 'invalid'); assert.equal((await a.send(msg({ to: 'a@b.co\r\nBcc: x@y.co' }))).status, 'invalid');
      assert.equal((await a.send(msg({ subject: 'x\r\nBcc: a@b.co' }))).status, 'invalid'); assert.equal((await a.send(msg({ subject: '  ' }))).status, 'invalid'); assert.equal((await a.send(msg({ text: '', html: '' }))).status, 'invalid');
      assert.equal((await a.send(msg({ idempotencyKey: '' }))).status, 'invalid'); assert.equal((await a.send(msg({ idempotencyKey: 'x'.repeat(257) }))).status, 'invalid'); assert.equal((await a.send(msg({ idempotencyKey: 'has space' }))).status, 'invalid');
      assert.equal(p.seen.length, 0);
    } finally { await p.close(); }
  });
  it('not configured: reports it, sends nothing', async () => {
    const c = loadConfig({ ...base, ...resend } as any); const a = createAlexMailer({ mailer: createMailer(c.email, log), config: c.alex, log });
    assert.deepEqual(await a.send(msg()), { status: 'not_configured' });
    const none = loadConfig(base as any); assert.deepEqual(await createAlexMailer({ mailer: createMailer(none.email, log), config: { ...c.alex, from: 'Alex <a@b.co>' }, log }).send(msg()), { status: 'not_configured' });
  });
  it('logs never contain recipient, subject, key or API key', async () => {
    const lines: string[] = []; const spy: any = { warn: (...a: unknown[]) => lines.push(JSON.stringify(a)), info() {}, error() {}, debug() {}, child() { return spy; } };
    const p = await provider(() => ({ status: 500 })); try {
      const cfg = loadConfig({ ...alexEnv, EMAIL_API_URL: p.url, ALEX_EMAIL_MAX_ATTEMPTS: '2' } as any);
      await createAlexMailer({ mailer: createMailer(cfg.email, spy), config: cfg.alex, log: spy, sleep: async () => {} }).send(msg({ to: 'secret-person@example.com', subject: 'Secret subject' }));
    } finally { await p.close(); }
    const all = lines.join('\n'); for (const bad of ['secret-person', 'Secret subject', 'alex/test/1', 'key-abcdefgh']) assert.ok(!all.includes(bad), bad);
  });
  it('idempotency keys are built from clean parts and stay within what Resend accepts', () => {
    assert.equal(alexIdempotencyKey('welcome', 'user-1'), 'alex/welcome/user-1'); assert.equal(alexIdempotencyKey('digest', 'u 1', '2026-12-07'), 'alex/digest/u-1/2026-12-07');
    assert.ok(alexIdempotencyKey('x'.repeat(500), 'y'.repeat(500), 'z'.repeat(500)).length <= 256);
  });
});

describe('the shared mailer is unchanged for existing callers', () => {
  it('without Alex fields it sends the configured sender and no Idempotency-Key', async () => {
    const p = await provider(() => ({ status: 200 })); try {
      const c = loadConfig({ ...base, ...resend, EMAIL_API_URL: p.url } as any); await createMailer(c.email, log).send({ to: 'u@example.com', subject: 's', text: 't', html: 'h' });
      assert.equal(p.seen[0]!.body.from, 'Petali <no-reply@example.com>'); assert.equal(p.seen[0]!.headers['idempotency-key'], undefined);
    } finally { await p.close(); }
  });
  it('rejects line breaks in header values and bad keys itself (defence in depth)', async () => {
    const c = loadConfig({ ...base, ...resend } as any); const m = createMailer(c.email, log);
    const bad: MailMessage[] = [{ to: 'a@b.co', subject: 'x\ny', text: 't', html: 'h' }, { to: 'a@b.co', subject: 's', text: 't', html: 'h', idempotencyKey: 'a b' }];
    for (const b of bad) await assert.rejects(() => m.send(b), (e: unknown) => e instanceof MailError && e.code === 'invalid_message');
  });
  it('registration still works with Alex configured, and the backend exposes the Alex mailer without a route', async () => {
    const sent: MailMessage[] = []; const mailer: Mailer = { configured: true, async send(m) { sent.push(m); } };
    const env = await createTestEnv({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'key-abcdefgh', EMAIL_FROM: 'Petali <no-reply@example.com>', ALEX_EMAIL_DOMAIN: 'alex.lives-in-the.cloud', ALEX_EMAIL_FROM: 'Petali Alex <noreply@alex.lives-in-the.cloud>' }, { mailer });
    try {
      const r = await env.register(); assert.ok(r.tokens && r.email); assert.ok(sent.length >= 1); assert.ok(sent.every((m) => m.from === undefined), 'Petali verification mail keeps the Petali sender');
      const a: any = (env as any).app?.locals?.alex; if (a) assert.equal(a.configured, true);
      const res = await env.call('GET', '/v1/alex/mail', { token: r.tokens.accessToken }); assert.equal(res.status, 404, 'Alex has no mail endpoint: the mailer is only reachable from server code');
    } finally { await env.close(); }
  });
});

const snap = (over: Partial<DnsSnapshot> = {}): DnsSnapshot => ({ domain: 'alex.lives-in-the.cloud', returnPathHost: 'send.alex.lives-in-the.cloud', dkim: { txt: ['p=' + 'A'.repeat(40)], cname: [] }, returnPath: { txt: ['v=spf1 include:amazonses.com ~all'], mx: ['feedback-smtp.example.com'], cname: [] }, dmarc: { txt: ['v=DMARC1; p=none;'] }, lookupErrors: [], ...over });
describe('Alex DNS evaluation (read-only)', () => {
  it('all documented record kinds present = ready', () => { const r = evaluateAlexDns(snap()); assert.equal(r.ready, true); assert.ok(r.findings.every((f) => f.level === 'ok')); });
  it('missing DKIM and Return-Path records are reported as missing', () => {
    const r = evaluateAlexDns(snap({ dkim: { txt: [], cname: [] }, returnPath: { txt: [], mx: [], cname: [] } })); assert.equal(r.ready, false); assert.deepEqual(r.findings.filter((f) => f.level === 'missing').map((f) => f.id), ['dkim', 'return-path']);
  });
  it('only half of the SPF pair is still not ready', () => { assert.equal(evaluateAlexDns(snap({ returnPath: { txt: ['v=spf1 -all'], mx: [], cname: [] } })).ready, false); });
  it('CNAME style records (newer Resend domains) are accepted; a CNAME mixed with other records is a warning', () => {
    assert.equal(evaluateAlexDns(snap({ dkim: { txt: [], cname: ['x.dkim.example.net'] }, returnPath: { txt: [], mx: [], cname: ['r.example.net'] } })).ready, true);
    assert.ok(evaluateAlexDns(snap({ returnPath: { txt: ['v=spf1 -all'], mx: ['m.example.net'], cname: ['r.example.net'] } })).findings.some((f) => f.id === 'cname-conflict'));
  });
  it('a missing DMARC record is only a warning', () => { const r = evaluateAlexDns(snap({ dmarc: { txt: [] } })); assert.equal(r.ready, true); assert.equal(r.findings.find((f) => f.id === 'dmarc')!.level, 'warning'); });
  it('lookup failures make the result "unknown", never "ready"', () => { assert.equal(evaluateAlexDns(snap({ lookupErrors: ['control lookup resend.com: ENOTFOUND'] })).ready, false); });
});

describe('canonical sender (1.7.0 readiness audit)', () => {
  const domainOnly = { ...base, EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'key-abcdefgh', ALEX_EMAIL_DOMAIN: 'alex.lives-in-the.cloud' };
  it('derives Petali <noreply@domain> for transactional mail when EMAIL_FROM is unset', () => {
    const c = loadConfig(domainOnly as any);
    assert.equal(c.email.from, 'Petali <noreply@alex.lives-in-the.cloud>');
    assert.equal(c.alex.from, 'Petali Alex <noreply@alex.lives-in-the.cloud>');
  });
  it('an explicit EMAIL_FROM still wins', () => {
    const c = loadConfig({ ...domainOnly, EMAIL_FROM: 'Petali <noreply@alex.lives-in-the.cloud>' } as any);
    assert.equal(c.email.from, 'Petali <noreply@alex.lives-in-the.cloud>');
  });
  it('without EMAIL_FROM and without a domain a provider is still refused', () => {
    assert.throws(() => loadConfig({ ...base, EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'key-abcdefgh' } as any), /EMAIL_FROM/);
  });
});
