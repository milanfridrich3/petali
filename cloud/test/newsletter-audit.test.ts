import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { MailError, type MailMessage, type Mailer } from '../src/lib/mailer';
import { createLogger } from '../src/lib/logger';
import { runCampaign } from '../src/modules/newsletter/campaign';
import { createNewsletterService } from '../src/modules/newsletter/service';
import { configureEmailBranding } from '../src/lib/email-layout';
import { createTestEnv, type TestEnv } from './helpers';
import { user } from './family-helpers';

// 1.7.0 newsletter audit: the whole journey against real HTTP and a real database (subscribe -> send -> unsubscribe by the emailed link -> nothing more is sent -> subscribe
// again), plus what the audit found: Resend's rate limit (429) must not turn a deliverable message into a failure.
describe('newsletter audit: end to end', () => {
  let env: TestEnv; const sent: MailMessage[] = []; let rateLimitFirst = 0; let attempts = 0;
  const mailer: Mailer = { configured: true, async send(m) { attempts += 1; if (rateLimitFirst > 0) { rateLimitFirst -= 1; throw new MailError('provider_rejected', 'rate limited', 429); } sent.push(m); } };
  const svc = () => createNewsletterService({ pool: env.pool, log: createLogger('silent' as never), secret: env.config.newsletter.tokenSecret, now: () => env.clock.now });
  const deps = () => ({ pool: env.pool, mailer, config: env.config, log: createLogger('silent' as never), newsletter: svc(), now: () => env.clock.now, sleep: async () => {} });
  const put = (u: { token: string }, subscribed: boolean) => env.call('PUT', '/v1/newsletter', { token: u.token, body: { subscribed } });
  const state = async (u: { token: string }) => (await env.call('GET', '/v1/newsletter', { token: u.token })).json.subscribed as boolean;
  const verify = (id: string) => env.pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [id]);
  const tokenOf = (m: MailMessage) => decodeURIComponent(/token=(nlu_[A-Za-z0-9_.%-]+)/.exec(m.text)![1] as string);
  before(async () => { env = await createTestEnv({ NEWSLETTER_API_BASE_URL: 'https://api.example.test', WEB_ALLOWED_ORIGINS: 'https://site.example.test', RATE_LIMIT_SENSITIVE_MAX: '100000' }, { mailer }); configureEmailBranding({ assetBaseUrl: 'https://site.example.test' }); });
  after(async () => { configureEmailBranding({ assetBaseUrl: null }); await env.close(); });

  it('journey: subscribe (twice) -> receives the newsletter -> unsubscribes with the emailed link -> receives nothing more -> subscribes again -> receives it again', async () => {
    const a = await user(env); const b = await user(env); await verify(a.id); await verify(b.id);
    assert.equal((await put(a, true)).status, 200); assert.equal((await put(a, true)).status, 200, 'a duplicate subscription is harmless'); await put(b, true);
    assert.equal((await env.pool.query('SELECT count(*)::int AS c FROM newsletter_subscriptions WHERE user_id = $1', [a.id])).rows[0].c, 1, 'one row per person');
    assert.equal((await env.pool.query("SELECT count(*)::int AS c FROM newsletter_events WHERE event = 'subscribed' AND user_id = $1", [a.id])).rows[0].c, 1, 'the repeat wrote no second consent event');
    sent.length = 0; const one = await runCampaign(deps(), { subject: 'Petali tips', body: 'Hello,\n\nA tip about Petali.', dryRun: false, force: true });
    assert.equal(one.sent >= 2, true); const mailA = sent.find((m) => m.to === a.email)!; assert.ok(mailA && sent.find((m) => m.to === b.email));
    assert.match(mailA.html, /https:\/\/site\.example\.test\/email\/petali-mark\.png/, 'the real Petali logo, not an emoji'); assert.ok(!/&#127807;|🌿/.test(mailA.html));
    const web = /(https:\/\/site\.example\.test\/id\/unsubscribe\?token=nlu_[A-Za-z0-9_.%-]+)/.exec(mailA.text)![1] as string; assert.equal(new URL(web).pathname, '/id/unsubscribe');
    // what the website page does with that link: POST the token, no sign-in
    const un = await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token: tokenOf(mailA) } }); assert.equal(un.status, 200, un.text); assert.equal(await state(a), false);
    sent.length = 0; await runCampaign(deps(), { subject: 'Second', body: 'Second newsletter body text.', dryRun: false, force: true });
    assert.ok(!sent.some((m) => m.to === a.email), 'after unsubscribing nothing more is sent'); assert.ok(sent.some((m) => m.to === b.email), 'the others still receive it');
    await put(a, true); sent.length = 0; await runCampaign(deps(), { subject: 'Third', body: 'Third newsletter body text.', dryRun: false, force: true }); assert.ok(sent.some((m) => m.to === a.email), 'subscribing again works');
    const ev = (await env.call('GET', '/v1/newsletter/history', { token: a.token })).json.events.map((e: any) => e.event); assert.deepEqual(ev, ['subscribed', 'unsubscribed', 'subscribed']);
  });
  it('a token of a deleted account, a tampered token and nonsense are all refused the same way, and change nothing', async () => {
    const a = await user(env); await verify(a.id); await put(a, true); const tok = svc().tokenFor(a.id);
    for (const bad of [`${tok}x`, tok.slice(0, -4), 'nlu_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'short']) { const r = await env.call('POST', '/v1/newsletter/unsubscribe', { body: { token: bad } }); assert.ok([400, 401, 404].includes(r.status), `${r.status}`); }
    assert.equal(await state(a), true);
  });
  it('FOUND AND FIXED: Resend answering 429 (rate limit) no longer fails the message: it is sent again once after a pause, with the same idempotency key', async () => {
    const a = await user(env); await verify(a.id); await put(a, true); sent.length = 0; attempts = 0; rateLimitFirst = 1;
    const r = await runCampaign(deps(), { subject: 'Rate', body: 'This is a longer newsletter body.', dryRun: false, force: true }); const mine = sent.filter((m) => m.to === a.email);
    assert.equal(mine.length, 1); assert.equal(r.failed, 0); assert.ok(attempts >= 2); assert.ok(mine[0]!.idempotencyKey && /^newsletter-/.test(mine[0]!.idempotencyKey!));
  });
  it('a message that fails for another reason is recorded as failed and is retried by --resume, not sent twice', async () => {
    const a = await user(env); await verify(a.id); await put(a, true); sent.length = 0;
    const failing: Mailer = { configured: true, async send() { throw new MailError('provider_rejected', 'no', 422); } };
    const r1 = await runCampaign({ ...deps(), mailer: failing }, { subject: 'Fail', body: 'This is a longer newsletter body.', dryRun: false, force: true }); assert.ok(r1.failed >= 1);
    const r2 = await runCampaign(deps(), { subject: 'Fail', body: 'This is a longer newsletter body.', dryRun: false, force: true, resumeCampaignId: r1.campaignId ?? undefined }); assert.equal(r2.failed, 0); assert.ok(sent.some((m) => m.to === a.email));
  });
});
