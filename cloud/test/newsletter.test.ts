import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { createNewsletterService, CONSENT_TEXT_VERSION } from '../src/modules/newsletter/service';
import { runCampaign } from '../src/modules/newsletter/campaign';
import { createLogger } from '../src/lib/logger';
import { createTestEnv, type TestEnv } from './helpers';
import { fakeMailer, user, type FakeMailer, type User } from './family-helpers';

const nl = (env: TestEnv, u: { token: string }, method: string, path = '', body?: unknown) => env.call(method, `/v1/newsletter${path}`, { token: u.token, ...(body !== undefined ? { body } : {}) });
const verify = (env: TestEnv, u: User) => env.pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [u.id]);

describe('petali newsletter: opt-in, evidence, one-click unsubscribe, safe sending', () => {
  let env: TestEnv; let mail: FakeMailer;
  before(async () => { mail = fakeMailer(); env = await createTestEnv({ NEWSLETTER_API_BASE_URL: 'https://api.example.com', RATE_LIMIT_SENSITIVE_MAX: '100000' }, { mailer: mail }); });
  after(async () => { await env.close(); });
  const service = () => createNewsletterService({ pool: env.pool, log: createLogger('silent' as never), secret: env.config.newsletter.tokenSecret, now: () => env.clock.now });
  const deps = () => ({ pool: env.pool, mailer: mail, config: env.config, log: createLogger('silent' as never), newsletter: service(), now: () => env.clock.now, sleep: async () => {} });
  const news = () => mail.sent.filter((m) => m.headers && m.headers['List-Unsubscribe']);   // verification emails also pass through the same fake mailer
  const tokenOf = (m: { text: string }): string => { const x = /token=(nlu_[A-Za-z0-9_.%-]+)/.exec(m.text); assert.ok(x, 'unsubscribe link in the email'); return decodeURIComponent(x[1] as string); };

  it('nobody is subscribed by default: registration without the box, or with it false, creates no subscription', async () => {
    const a = await user(env); const b = await user(env, { newsletter: false });
    for (const u of [a, b]) { const r = await nl(env, u, 'GET'); assert.equal(r.status, 200); assert.equal(r.json.subscribed, false); }
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM newsletter_subscriptions WHERE user_id = ANY($1)', [[a.id, b.id]])).rows[0].n, 0);
  });

  it('registering with the box ticked records the consent (source registration, wording version); the response says so', async () => {
    const r = await env.register(undefined, undefined, { newsletter: true, newsletterConsentTextVersion: CONSENT_TEXT_VERSION });
    const id = (await env.pool.query('SELECT id FROM users WHERE petali_id = $1', [r.user.petaliId])).rows[0].id;
    const ev = (await env.pool.query('SELECT event, source, consent_text_version FROM newsletter_events WHERE user_id = $1', [id])).rows;
    assert.deepEqual(ev, [{ event: 'subscribed', source: 'registration', consent_text_version: CONSENT_TEXT_VERSION }]);
    const reg = await env.call('POST', '/v1/auth/register', { body: { email: `n${Date.now()}@example.com`, password: 'correct horse battery staple', dateOfBirth: '1990-01-01', newsletter: true } });
    assert.equal(reg.status, 201, reg.text); assert.equal(reg.json.newsletter.subscribed, true);
  });

  it('a wrong newsletter field type is rejected and an outdated wording version is refused', async () => {
    const bad = await env.call('POST', '/v1/auth/register', { body: { email: 'bad@example.com', password: 'correct horse battery staple', newsletter: 'yes' } });
    assert.equal(bad.status, 400);
    const u = await user(env);
    const old = await nl(env, u, 'PUT', '', { subscribed: true, consentTextVersion: '1999-0' });
    assert.equal(old.status, 400); assert.equal(old.json.error.code, 'consent_text_outdated');
    assert.equal((await nl(env, u, 'GET')).json.subscribed, false);
  });

  it('settings: subscribe and unsubscribe are recorded in order; repeating the same choice writes nothing; unsubscribing is immediate; the person can read the history', async () => {
    const u = await user(env);
    assert.equal((await nl(env, u, 'PUT', '', { subscribed: false })).json.subscribed, false);
    assert.equal((await nl(env, u, 'PUT', '', { subscribed: true })).json.subscribed, true);
    assert.equal((await nl(env, u, 'PUT', '', { subscribed: true })).json.subscribed, true);
    env.clock.advance(60_000);
    const off = await nl(env, u, 'PUT', '', { subscribed: false }); assert.equal(off.json.subscribed, false); assert.ok(off.json.unsubscribedAt);
    assert.equal((await nl(env, u, 'GET')).json.subscribed, false, 'effective immediately');
    const h = (await nl(env, u, 'GET', '/history')).json.events;
    assert.deepEqual(h.map((e: { event: string; source: string }) => `${e.event}:${e.source}`), ['subscribed:settings', 'unsubscribed:settings']);
    assert.equal((await env.call('GET', '/v1/newsletter')).status, 401, 'state needs a sign-in');
    assert.equal((await env.call('PUT', '/v1/newsletter', { body: { subscribed: true } })).status, 401);
    const other = await user(env); assert.equal((await nl(env, other, 'GET', '/history')).json.events.length, 0, 'nobody sees another person\'s history');
  });

  it('sending: only subscribed + verified accounts; footer, unsubscribe link and List-Unsubscribe headers; the public one-click and link unsubscribe work without sign-in and are idempotent', async () => {
    mail.sent.length = 0;
    const yes = await user(env); const unverified = await user(env); const no = await user(env); const never = await user(env);
    for (const u of [yes, unverified, no]) await nl(env, u, 'PUT', '', { subscribed: true });
    await nl(env, no, 'PUT', '', { subscribed: false });
    await verify(env, yes); await verify(env, no); await verify(env, never);
    const base = (await env.pool.query('SELECT count(*)::int AS n FROM newsletter_subscriptions s JOIN users u ON u.id=s.user_id WHERE s.status=\'subscribed\' AND u.email_verified_at IS NOT NULL')).rows[0].n;
    const dry = await runCampaign(deps(), { subject: 'Tips', body: 'Hello there, here is a tip about Petali.', dryRun: true });
    assert.equal(dry.eligible, base); assert.equal(news().length, 0, 'a dry run sends nothing');
    const r = await runCampaign(deps(), { subject: 'Petali tips', body: 'Hello there,\n\nHere is a tip about Petali widgets.', dryRun: false });
    assert.equal(r.sent, base); assert.equal(r.failed, 0);
    const to = news().map((m) => m.to); assert.ok(to.includes(yes.email)); for (const u of [unverified, no, never]) assert.ok(!to.includes(u.email), 'only subscribed and verified');
    const m = news().find((x) => x.to === yes.email)!;
    assert.match(m.text, /Unsubscribe with one click: https?:\/\/[^\s]+\/id\/unsubscribe\?token=nlu_/); assert.match(m.html, /Unsubscribe with one click/);
    assert.match(m.headers!['List-Unsubscribe']!, /^<https:\/\/api\.example\.com\/v1\/newsletter\/unsubscribe\/one-click\?token=nlu_[^>]+>, <https?:\/\//);
    assert.equal(m.headers!['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    const token = tokenOf(m);
    // a mail scanner opening the link with GET changes nothing
    assert.equal((await env.call('GET', `/v1/newsletter/unsubscribe?token=${token}`)).status, 404);
    assert.equal((await nl(env, yes, 'GET')).json.subscribed, true);
    const one = await env.call('POST', `/v1/newsletter/unsubscribe/one-click?token=${encodeURIComponent(token)}`, { raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    assert.equal(one.status, 200, one.text); assert.equal((await nl(env, yes, 'GET')).json.subscribed, false, 'immediate');
    const again = await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token } }); assert.equal(again.status, 200, 'idempotent');
    const ev = (await nl(env, yes, 'GET', '/history')).json.events.map((e: { event: string; source: string }) => `${e.event}:${e.source}`);
    assert.deepEqual(ev, ['subscribed:settings', 'unsubscribed:one_click'], 'one unsubscribe event only, with its source');
  });

  it('tokens: forged, truncated, someone else\'s signature and random values are rejected with the same answer and change nothing', async () => {
    const u = await user(env); const v = await user(env);
    await nl(env, u, 'PUT', '', { subscribed: true }); await nl(env, v, 'PUT', '', { subscribed: true });
    const t = service().tokenFor(u.id); const tv = service().tokenFor(v.id);
    const sigOf = (x: string) => x.split('.')[1]!;
    const forged = `${t.split('.')[0]}.${sigOf(tv)}`;
    for (const bad of ['nlu_x', 'garbage', `${t}A`, forged, t.slice(0, -2), `nlu_${'A'.repeat(22)}.${'B'.repeat(43)}`, '']) {
      const r = await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token: bad.length ? bad : 'short-token-x' } });
      assert.equal(r.status, 400, `rejected: ${bad}`); assert.ok(['unsubscribe_invalid', 'validation_failed'].includes(r.json.error.code));
    }
    assert.equal((await nl(env, u, 'GET')).json.subscribed, true); assert.equal((await nl(env, v, 'GET')).json.subscribed, true);
    assert.equal((await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token: t, extra: 1 } })).status, 400, 'strict body');
    assert.equal((await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token: t } })).status, 200);
    assert.equal((await nl(env, u, 'GET')).json.subscribed, false); assert.equal((await nl(env, v, 'GET')).json.subscribed, true, 'only the owner of the token');
  });

  it('someone who unsubscribes while a campaign runs gets nothing more; a resumed campaign sends nobody twice; failures are retried only', async () => {
    mail.sent.length = 0;
    const a = await user(env); const b = await user(env);
    for (const u of [a, b]) { await nl(env, u, 'PUT', '', { subscribed: true }); await verify(env, u); }
    await env.pool.query('DELETE FROM newsletter_deliveries'); await env.pool.query('DELETE FROM newsletter_campaigns');
    const subs = (await env.pool.query('SELECT s.user_id, u.email FROM newsletter_subscriptions s JOIN users u ON u.id=s.user_id WHERE s.status = \'subscribed\' AND u.email_verified_at IS NOT NULL AND u.deletion_requested_at IS NULL ORDER BY s.user_id')).rows as { user_id: string; email: string }[];
    assert.ok(subs.length >= 2); const leaver = subs[subs.length - 1]!;
    const inner = mail.send.bind(mail); let count = 0;
    mail.send = async (m) => { count += 1; if (count === 1) await service().set(leaver.user_id, false, 'settings'); return inner(m); };   // the LAST person leaves while the first message is being sent
    const r1 = await runCampaign(deps(), { subject: 'Second', body: 'A longer body of the newsletter text.', dryRun: false, force: true });
    mail.send = inner;
    assert.equal(r1.skippedUnsubscribed, 1, JSON.stringify(r1)); assert.equal(r1.sent, subs.length - 1);
    assert.ok(!news().some((m) => m.to === leaver.email), 'the person who left got nothing');
    const before = news().length;
    const r2 = await runCampaign(deps(), { subject: 'Second', body: 'A longer body of the newsletter text.', dryRun: false, resumeCampaignId: r1.campaignId as string });
    assert.equal(r2.sent, 0); assert.equal(news().length, before, 'resume sends nobody twice');
    // failure then retry
    await nl(env, b, 'PUT', '', { subscribed: true });
    mail.failNext = true; await env.pool.query('DELETE FROM newsletter_deliveries'); await env.pool.query('DELETE FROM newsletter_campaigns');
    const r3 = await runCampaign(deps(), { subject: 'Third', body: 'Yet another long newsletter body text.', dryRun: false, force: true });
    assert.equal(r3.failed, 1);
    const sentBefore = news().length; const r4 = await runCampaign(deps(), { subject: 'Third', body: 'Yet another long newsletter body text.', dryRun: false, resumeCampaignId: r3.campaignId as string });
    assert.equal(r4.sent, 1, 'only the failed one is retried'); assert.equal(news().length, sentBefore + 1);
  });

  it('frequency guard: a second campaign within the minimum interval is refused unless forced', async () => {
    const u = await user(env); await nl(env, u, 'PUT', '', { subscribed: true }); await verify(env, u);
    await env.pool.query('DELETE FROM newsletter_campaigns'); mail.failNext = false;
    await runCampaign(deps(), { subject: 'One', body: 'First newsletter body, long enough.', dryRun: false });
    await assert.rejects(runCampaign(deps(), { subject: 'Two', body: 'Second newsletter body, long enough.', dryRun: false }), /rarely|days ago/);
    env.clock.advance(26 * 86_400_000);
    const ok = await runCampaign(deps(), { subject: 'Two', body: 'Second newsletter body, long enough.', dryRun: false }); assert.ok(ok.campaignId);
    await assert.rejects(runCampaign(deps(), { subject: 'bad\nsubject', body: 'long enough body for the text.', dryRun: false, force: true }), /one line/);
    await assert.rejects(runCampaign({ ...deps(), mailer: fakeMailer(false) }, { subject: 'X', body: 'long enough body for the text.', dryRun: false, force: true }), /not configured/);
  });

  it('account deletion: the subscription goes, the consent evidence stays pseudonymised (no address, no account link)', async () => {
    const u = await user(env); await nl(env, u, 'PUT', '', { subscribed: true }); await nl(env, u, 'PUT', '', { subscribed: false });
    await env.pool.query('DELETE FROM users WHERE id = $1', [u.id]);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM newsletter_subscriptions WHERE user_id = $1', [u.id])).rows[0].n, 0);
    const ev = (await env.pool.query('SELECT user_id, email_hash FROM newsletter_events WHERE email_hash NOT LIKE \'\' AND user_id IS NULL ORDER BY id DESC LIMIT 2')).rows;
    assert.ok(ev.length >= 2); for (const e of ev) { assert.equal(e.user_id, null); assert.match(e.email_hash, /^[0-9a-f]{64}$/); assert.ok(!e.email_hash.includes(u.email)); }
  });

  it('the evidence log is append-only in practice: no route changes or deletes events', async () => {
    const u = await user(env);
    for (const [m, p] of [['DELETE', '/history'], ['PUT', '/history'], ['PATCH', '']] as const) { const r = await nl(env, u, m, p, {}); assert.ok([404, 405].includes(r.status), `${m} ${p} -> ${r.status}`); }
  });
});
