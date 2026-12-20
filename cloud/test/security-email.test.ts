import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { MailError, type Mailer, type MailMessage } from '../src/lib/mailer';
import { diagnoseProviderError } from '../src/lib/mailer';
import { renderEmail } from '../src/lib/email-layout';
import { accountDeletedEmail, loginCodeEmail, newLoginEmail, newsletterEmail, verificationEmail, familyInvitationEmail, twoFactorChangeEmail, alexSummaryEmail } from '../src/lib/email-templates';
import { describeClient, maskIp } from '../src/modules/auth/security';
import { createTestEnv, STRONG, type TestEnv } from './helpers';

// Email two-factor authentication, new-sign-in notifications and the shared email layout (Petali 1.7.0 final corrections). Real PostgreSQL, mail captured in memory.
const WIN_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const WEB = { origin: 'https://petali.netlify.app', 'x-petali-web': '1' };

describe('shared email layout and templates', () => {
  it('every template is built from the same layout: brand row, card, button, footer, plain-text alternative, escaped values', () => {
    const all = [
      verificationEmail({ displayName: 'Eve', link: 'https://x.example/id/verify?token=a&b=1', ttlHours: 24 }),
      loginCodeEmail({ displayName: 'Eve', code: '123456', ttlMinutes: 10, purpose: 'login' }),
      newLoginEmail({ displayName: 'Eve', whenUtc: '2026-12-13 10:00 UTC', browser: 'Chrome on Windows', network: '203.0.113.x', securityUrl: 'https://x.example/id/settings' }),
      twoFactorChangeEmail({ displayName: 'Eve', change: 'enabled', securityUrl: 'https://x.example/id/settings' }),
      accountDeletedEmail({ displayName: 'Eve' }),
      familyInvitationEmail({ inviterName: 'Eve', familyName: 'Home', role: 'parent', code: 'ABCD-EFGH', ttlDays: 7 }),
      newsletterEmail({ subject: 'News', body: 'Hello\n\nWorld', unsubscribeUrl: 'https://x.example/u', settingsUrl: 'https://x.example/s' }),
      alexSummaryEmail({ lang: 'en', body: 'Summary\n\nPoint' }),
    ];
    for (const m of all) {
      assert.ok(m.subject.length > 3); assert.match(m.html, /^<!doctype html>/); assert.match(m.html, /max-width:5[06]0px/, 'same card width family'); assert.match(m.html, /Manrope/, 'same typography'); assert.match(m.html, /#25664a/, 'same brand colour');
      assert.match(m.html, /@media \(max-width:520px\)/, 'responsive'); assert.ok(!/&#127807;/.test(m.html), 'no emoji brand mark'); assert.match(m.html, /width="36" height="36"|>P</, 'the Petali logo tile (image when the website address is known, the letter P otherwise)'); assert.ok(m.text.length > 20 && !/<[a-z]/.test(m.text), 'plain text alternative without markup');
    }
    assert.match(all[0]!.html, /href="https:\/\/x\.example\/id\/verify\?token=a&amp;b=1"/); assert.match(all[0]!.text, /token=a&b=1/);
    assert.match(renderEmail({ lang: 'en', brand: 'B', title: '<b>t</b>', blocks: [{ t: 'p', text: '<script>x</script>' }] }).html, /&lt;script&gt;/);
  });
  it('verification, sign-in code, new sign-in, two-factor notices and deletion exist in Czech and English', () => {
    assert.match(loginCodeEmail({ displayName: 'Eva', code: '123456', ttlMinutes: 10, purpose: 'login', lang: 'cs' }).subject, /přihlašovací kód/); assert.match(verificationEmail({ displayName: 'Eva', link: 'https://x/y', ttlHours: 24, lang: 'cs' }).html, /lang="cs"/);
    assert.match(newLoginEmail({ displayName: null, whenUtc: 'x', browser: 'y', network: null, securityUrl: 'https://x', lang: 'cs' }).text, /Nové přihlášení|přihlášení/); assert.match(accountDeletedEmail({ displayName: null, lang: 'cs' }).subject, /smazán/);
  });
  it('the new-sign-in email states facts and never calls the sign-in suspicious; the login code email warns about sharing the code', () => {
    const n = newLoginEmail({ displayName: 'Eve', whenUtc: 'now', browser: 'Chrome on Windows', network: '203.0.113.x', securityUrl: 'https://x/s' });
    assert.ok(!/suspicious|attack detected|hacked|compromised/i.test(n.text), 'no unreliable accusation'); assert.match(n.text, /If this was you/); assert.match(n.text, /If it was not you/); assert.ok(!/location/i.test(n.text.replace(/We do not determine a location\./, '')));
    assert.match(loginCodeEmail({ displayName: null, code: '000111', ttlMinutes: 10, purpose: 'login' }).text, /never ask you for this code/);
  });
  it('client description and IP shortening are coarse and never reveal a full address', () => {
    assert.equal(describeClient(WIN_CHROME, null).label, 'Chrome on Windows'); assert.equal(describeClient(MAC_SAFARI, null).label, 'Safari on macOS');
    assert.equal(describeClient(WIN_CHROME.replace('Chrome/130.0', 'Chrome/131.0'), null).family, describeClient(WIN_CHROME, null).family, 'a browser update is not a new device');
    assert.equal(maskIp('203.0.113.77'), '203.0.113.x'); assert.equal(maskIp('::ffff:198.51.100.9'), '198.51.100.x'); assert.match(maskIp('2001:db8:abcd:12:1:2:3:4') ?? '', /^2001:db8:abcd:…$/); assert.equal(maskIp(null), null);
  });
  it('provider rejections are explained: unverified domain, testing mode, bad key', () => {
    assert.match(diagnoseProviderError(403, 'validation_error', 'The petali.app domain is not verified. Please, add and verify your domain'), /not verified in Resend/);
    assert.match(diagnoseProviderError(403, 'validation_error', 'You can only send testing emails to your own email address'), /ONLY to the account owner/);
    assert.match(diagnoseProviderError(401, 'invalid_api_key', 'API key is invalid'), /EMAIL_API_KEY/); assert.match(diagnoseProviderError(422, 'validation_error', 'Invalid from'), /EMAIL_FROM/);
  });
});

describe('email two-factor authentication and new-sign-in notifications (real PostgreSQL)', () => {
  let env: TestEnv; const mails: MailMessage[] = []; let failSends = false; let n = 0;
  const mailer: Mailer = { configured: true, async send(m) { if (failSends) throw new MailError('provider_rejected', 'rejected', 403, 'validation_error', 'x'); mails.push(m); } };
  before(async () => { env = await createTestEnv({}, { mailer }); });
  after(async () => { await env.close(); });
  const codeMails = () => mails.filter((m) => /sign-in code|turn on email verification/i.test(m.subject));
  const lastCode = () => { const m = codeMails().at(-1)!; return /\b(\d{6})\b/.exec(m.text)![1] as string; };
  const verified = async (): Promise<{ email: string; password: string; token: string; userAgent: string }> => {
    n += 1; const a = await env.register(`tf${n}@example.com`, STRONG); await env.pool.query('UPDATE users SET email_verified_at = now() WHERE email_normalized = $1', [a.email]);
    return { email: a.email, password: a.password, token: a.tokens.accessToken as string, userAgent: WIN_CHROME };
  };
  const login = (a: { email: string; password: string }, ua = WIN_CHROME) => env.call('POST', '/v1/auth/login', { body: { email: a.email, password: a.password }, headers: { 'user-agent': ua } });
  const enable = async (a: { token: string; password: string }) => {
    const s = await env.call('POST', '/v1/account/two-factor/start', { token: a.token, body: { password: a.password } }); assert.equal(s.status, 200, JSON.stringify(s.json));
    const e = await env.call('POST', '/v1/account/two-factor/enable', { token: a.token, body: { challengeId: s.json.challengeId, code: lastCode() } }); assert.equal(e.status, 200, JSON.stringify(e.json)); return e.json.recoveryCodes as string[];
  };

  it('is OFF by default for every account and nothing about sign-in changes', async () => {
    const a = await verified(); const st = await env.call('GET', '/v1/account/two-factor', { token: a.token }); assert.deepEqual([st.json.enabled, st.json.recoveryCodesRemaining], [false, 0]);
    const l = await login(a); assert.equal(l.status, 200); assert.ok(l.json.tokens.accessToken); assert.equal(l.json.user.twoFactorEmailEnabled, false);
  });

  it('turning it on needs the password, a verified address and a code that really arrived; it shows 8 recovery codes once', async () => {
    n += 1; const u = await env.register(`tfu${n}@example.com`, STRONG); const t = u.tokens.accessToken as string;
    assert.equal((await env.call('POST', '/v1/account/two-factor/start', { token: t, body: { password: STRONG } })).json.error.code, 'email_not_verified');
    const a = await verified();
    assert.equal((await env.call('POST', '/v1/account/two-factor/start', { token: a.token, body: { password: 'wrong-Password-1' } })).status, 403);
    const before = codeMails().length; const s = await env.call('POST', '/v1/account/two-factor/start', { token: a.token, body: { password: a.password } });
    assert.equal(s.status, 200); assert.equal(s.json.codeSent, true); assert.equal(codeMails().length, before + 1); assert.match(lastCode(), /^\d{6}$/);
    const bad = await env.call('POST', '/v1/account/two-factor/enable', { token: a.token, body: { challengeId: s.json.challengeId, code: '000000' } }); assert.equal(bad.status, 401);
    assert.equal((await env.call('GET', '/v1/account/two-factor', { token: a.token })).json.enabled, false, 'a wrong code turns nothing on');
    const ok = await env.call('POST', '/v1/account/two-factor/enable', { token: a.token, body: { challengeId: s.json.challengeId, code: lastCode() } });
    assert.equal(ok.status, 200); assert.equal(ok.json.recoveryCodes.length, 8); for (const c of ok.json.recoveryCodes) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const st = (await env.call('GET', '/v1/account/two-factor', { token: a.token })).json; assert.deepEqual([st.enabled, st.recoveryCodesRemaining], [true, 8]);
    assert.ok(mails.some((m) => /Email verification is on/.test(m.subject)), 'a notice that it was switched on');
    assert.ok(!JSON.stringify((await env.pool.query('SELECT * FROM two_factor_recovery_codes WHERE user_id = (SELECT id FROM users WHERE email_normalized = $1)', [a.email])).rows).includes(ok.json.recoveryCodes[0]), 'recovery codes are stored hashed');
  });

  it('with it on, a correct password alone gives NO session: a code is required, it works once, and the stored code is a hash', async () => {
    const a = await verified(); await enable(a);
    const l = await login(a); assert.equal(l.status, 200); assert.equal(l.json.twoFactorRequired, true); assert.equal(l.json.tokens, undefined); assert.equal(l.json.challenge.codeSent, true);
    const code = lastCode(); const row = (await env.pool.query('SELECT code_hash FROM login_challenges WHERE id = $1', [l.json.challenge.challengeId])).rows[0]; assert.notEqual(row.code_hash, code); assert.ok(!row.code_hash.includes(code));
    const v = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l.json.challenge.challengeId, code } }); assert.equal(v.status, 200); assert.ok(v.json.tokens.accessToken); assert.equal(v.json.user.twoFactorEmailEnabled, true);
    const again = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l.json.challenge.challengeId, code } }); assert.equal(again.status, 401, 'a code cannot be reused');
    const me = await env.call('GET', '/v1/account', { token: v.json.tokens.accessToken }); assert.equal(me.status, 200);
    assert.equal((await login({ email: a.email, password: 'wrong-Password-1' })).status, 401, 'a wrong password never reaches the code step');
  });

  it('brute force: five wrong guesses kill the challenge even for the right code; a code from another account is useless; a malformed id is refused', async () => {
    const a = await verified(); await enable(a); const l = await login(a); const id = l.json.challenge.challengeId; const code = lastCode();
    const other = await verified(); await enable(other); const lo = await login(other);
    for (let i = 0; i < 4; i += 1) assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code: i === 0 ? '999999' : String(100000 + i) } })).status, 401);
    const fifth = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code: '123123' } }); assert.equal(fifth.json.error.code, 'code_locked');
    assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code } })).status, 401, 'the right code no longer works after the lock');
    assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: lo.json.challenge.challengeId, code } })).status, 401, 'another account\'s code does not work');
    assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: 'not-a-challenge-id-not-a-challenge-id', code: '123456' } })).status, 401);
    assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code: 'abc' } })).status, 400);
  });

  it('a code expires after 10 minutes; resend has a cooldown and a cap, and a new code replaces the old one', async () => {
    const a = await verified(); await enable(a);
    const l = await login(a); const id = l.json.challenge.challengeId; const first = lastCode();
    assert.equal((await env.call('POST', '/v1/auth/login/resend-code', { body: { challengeId: id } })).status, 429, 'cooldown');
    env.clock.advance(61_000); const r = await env.call('POST', '/v1/auth/login/resend-code', { body: { challengeId: id } }); assert.equal(r.status, 200); const second = lastCode(); assert.notEqual(second, first);
    assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code: first } })).status, 401, 'the old code stopped working');
    env.clock.advance(61_000); assert.equal((await env.call('POST', '/v1/auth/login/resend-code', { body: { challengeId: id } })).status, 200);
    env.clock.advance(61_000); assert.equal((await env.call('POST', '/v1/auth/login/resend-code', { body: { challengeId: id } })).status, 429, 'at most 3 sends per sign-in');
    env.clock.advance(11 * 60_000); const stale = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: id, code: lastCode() } }); assert.equal(stale.status, 410); assert.equal(stale.json.error.code, 'code_expired');
  });

  it('too many codes per account in 15 minutes are refused', async () => {
    const a = await verified(); await enable(a); let last = 200;
    for (let i = 0; i < 8; i += 1) last = (await login(a)).status;
    assert.equal(last, 429);
  });

  it('a recovery code signs in once, is then dead, and the account is told', async () => {
    const a = await verified(); const codes = await enable(a); const l = await login(a); const before = mails.length;
    const v = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l.json.challenge.challengeId, code: codes[0]!.toLowerCase() } }); assert.equal(v.status, 200); assert.ok(v.json.tokens.accessToken);
    await new Promise((r) => setTimeout(r, 50)); assert.ok(mails.slice(before).some((m) => /recovery code was used/i.test(m.subject)));
    const l2 = await login(a); assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l2.json.challenge.challengeId, code: codes[0] } })).status, 401, 'one use only');
    assert.equal((await env.call('GET', '/v1/account/two-factor', { token: v.json.tokens.accessToken })).json.recoveryCodesRemaining, 7);
    const regen = await env.call('POST', '/v1/account/two-factor/recovery-codes', { token: v.json.tokens.accessToken, body: { password: a.password } }); assert.equal(regen.json.recoveryCodes.length, 8);
    const l3 = await login(a); assert.equal((await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l3.json.challenge.challengeId, code: codes[1] } })).status, 401, 'regenerated codes replace the old ones');
  });

  it('turning it off needs the password; afterwards sign-in is password only again and the recovery codes are gone', async () => {
    const a = await verified(); await enable(a); const t = (await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: (await login(a)).json.challenge.challengeId, code: lastCode() } })).json.tokens.accessToken as string;
    assert.equal((await env.call('POST', '/v1/account/two-factor/disable', { token: t, body: { password: 'wrong-Password-1' } })).status, 403);
    assert.equal((await env.call('POST', '/v1/account/two-factor/disable', { token: t, body: { password: a.password } })).status, 200);
    const l = await login(a); assert.ok(l.json.tokens.accessToken); assert.equal(l.json.twoFactorRequired, undefined);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM two_factor_recovery_codes WHERE user_id = (SELECT id FROM users WHERE email_normalized = $1)', [a.email])).rows[0].n, 0);
    assert.equal((await env.call('POST', '/v1/account/two-factor/disable', { token: t, body: { password: a.password } })).status, 409);
  });

  it('a failed email delivery never signs anybody in and never leaks the code; turning it on is refused when the code cannot be delivered', async () => {
    const a = await verified(); await enable(a);
    failSends = true; try {
      const l = await login(a); assert.equal(l.json.twoFactorRequired, true); assert.equal(l.json.challenge.codeSent, false); assert.equal(l.json.challenge.reason, 'delivery_failed'); assert.equal(l.json.tokens, undefined);
      const b = await verified(); const s = await env.call('POST', '/v1/account/two-factor/start', { token: b.token, body: { password: b.password } }); assert.equal(s.status, 502); assert.equal(s.json.error.code, 'email_delivery_failed');
      assert.equal((await env.call('GET', '/v1/account/two-factor', { token: b.token })).json.enabled, false);
    } finally { failSends = false; }
  });

  it('on the website the password step sets NO cookie; only the code sets the session cookie', async () => {
    const a = await verified(); await enable(a);
    const l = await env.call('POST', '/v1/web/session/login', { body: { email: a.email, password: a.password }, headers: WEB }); assert.equal(l.json.twoFactorRequired, true); assert.equal(l.headers.getSetCookie().length, 0); assert.equal(l.json.accessToken, undefined);
    const v = await env.call('POST', '/v1/web/session/login/verify-code', { body: { challengeId: l.json.challenge.challengeId, code: lastCode() }, headers: WEB }); assert.equal(v.status, 200); assert.ok(v.json.accessToken); assert.match(v.headers.getSetCookie().join(';'), /petali_rt=/);
  });

  // ---- new sign-in notifications ------------------------------------------------------------------------------------------------------------------------
  const newLoginMails = (to: string) => mails.filter((m) => m.to === to && /New sign-in/.test(m.subject));
  const settle = () => new Promise((r) => setTimeout(r, 80));
  it('a sign-in from an unknown browser/device sends an email with time, browser and shortened network; the first device and known devices send nothing', async () => {
    const a = await verified(); // registration already recorded a device: nothing is sent for the first sign-in
    await login(a, WIN_CHROME); await settle(); assert.equal(newLoginMails(a.email).length, 0, 'the first sign-in from a known device sends nothing');
    // the registration used no user agent, so the first recorded device is "unknown client"; a real browser is therefore new on the next sign-in only if it differs from all known ones
    await login(a, MAC_SAFARI); await settle(); const sent = newLoginMails(a.email); assert.equal(sent.length, 1, 'new browser + system'); assert.match(sent[0]!.text, /Safari on macOS/); assert.match(sent[0]!.text, /UTC/); assert.match(sent[0]!.text, /\.x|:…/);
    assert.ok(!/suspicious/i.test(sent[0]!.text) && !sent[0]!.text.includes(a.password));
    await login(a, MAC_SAFARI); await settle(); assert.equal(newLoginMails(a.email).length, 1, 'the same device again sends nothing');
  });
  it('the notification setting is independent: off = no mail, and it works without two-factor; two-factor works with notifications off', async () => {
    const a = await verified(); await login(a, WIN_CHROME);
    await env.call('PATCH', '/v1/account/settings', { token: a.token, body: { securityAlerts: false } });
    await login(a, MAC_SAFARI); await settle(); assert.equal(newLoginMails(a.email).length, 0, 'switched off');
    await env.call('PATCH', '/v1/account/settings', { token: a.token, body: { securityAlerts: true } });
    await login(a, 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0'); await settle(); assert.equal(newLoginMails(a.email).length, 1, 'on again');
    // two-factor on, notifications off: the code step works and sends no notification
    const b = await verified(); await enable(b); await env.call('PATCH', '/v1/account/settings', { token: b.token, body: { securityAlerts: false } });
    const l = await login(b, MAC_SAFARI); const v = await env.call('POST', '/v1/auth/login/verify-code', { body: { challengeId: l.json.challenge.challengeId, code: lastCode() }, headers: { 'user-agent': MAC_SAFARI } }); assert.equal(v.status, 200); await settle(); assert.equal(newLoginMails(b.email).length, 0);
  });
  it('an unverified address gets no notification, and a mail failure never breaks a sign-in', async () => {
    n += 1; const u = await env.register(`nv${n}@example.com`, STRONG); await login(u, WIN_CHROME); await login(u, MAC_SAFARI); await settle(); assert.equal(newLoginMails(u.email).length, 0, 'not verified: not mailed');
    const a = await verified(); await login(a, WIN_CHROME); failSends = true; try { const r = await login(a, MAC_SAFARI); assert.equal(r.status, 200); assert.ok(r.json.tokens.accessToken); await settle(); } finally { failSends = false; }
  });
});

describe('expired verification link: a new one can be requested without signing in', () => {
  let env: TestEnv; const mails: MailMessage[] = [];
  const mailer: Mailer = { configured: true, async send(m) { mails.push(m); } };
  before(async () => { env = await createTestEnv({ EMAIL_VERIFY_TTL_HOURS: '1' }, { mailer }); });
  after(async () => { await env.close(); });
  const tokenIn = (m: MailMessage) => decodeURIComponent(/verify\?token=([^\s"&<]+)/.exec(m.text)![1] as string);
  it('an expired link is refused as expired, and the same link asks for a fresh one; unknown or garbage tokens get the same neutral answer', async () => {
    await env.register('exp@example.com', STRONG); const first = mails.filter((m) => /Confirm your email/.test(m.subject)).at(-1)!; const old = tokenIn(first);
    env.clock.advance(2 * 3_600_000);
    assert.equal((await env.call('POST', '/v1/auth/verify-email', { body: { token: old } })).json.error.code, 'verification_expired');
    const n = mails.length; const r = await env.call('POST', '/v1/auth/resend-verification-by-link', { body: { token: old } }); assert.equal(r.status, 200); assert.deepEqual(r.json, { requested: true });
    assert.equal(mails.length, n + 1, 'a new email went out'); const fresh = tokenIn(mails.at(-1)!); assert.notEqual(fresh, old);
    assert.equal((await env.call('POST', '/v1/auth/verify-email', { body: { token: fresh } })).json.status, 'verified');
    const g = await env.call('POST', '/v1/auth/resend-verification-by-link', { body: { token: 'garbage.garbage.garbage' } }); assert.deepEqual(g.json, { requested: true }); assert.equal(mails.length, n + 1, 'nothing sent for a forged token');
    const again = await env.call('POST', '/v1/auth/resend-verification-by-link', { body: { token: old } }); assert.deepEqual(again.json, { requested: true }); assert.equal(mails.length, n + 1, 'already verified: nothing sent, same answer');
  });
});

describe('account deletion with the 1.7.0 final additions', () => {
  let env: TestEnv; const mails: MailMessage[] = [];
  const mailer: Mailer = { configured: true, async send(m) { mails.push(m); } };
  before(async () => { env = await createTestEnv({}, { mailer }); });
  after(async () => { await env.close(); });
  it('a subscribed account with two-factor on: everything goes, the withdrawal of consent is logged first, the notice is sent after the commit in the account language, and no token survives', async () => {
    const a = await env.register('del2@example.com', STRONG, { newsletter: true, newsletterConsentTextVersion: undefined });
    await env.pool.query('UPDATE users SET email_verified_at = now() WHERE email_normalized = $1', [a.email]);
    const uid = (await env.pool.query('SELECT id, petali_id FROM users WHERE email_normalized = $1', [a.email])).rows[0];
    await env.call('PUT', '/v1/newsletter', { token: a.tokens.accessToken, body: { subscribed: true } });
    await env.call('PATCH', '/v1/account/settings', { token: a.tokens.accessToken, body: { language: 'cs' } });
    const s = await env.call('POST', '/v1/account/two-factor/start', { token: a.tokens.accessToken, body: { password: a.password } });
    await env.call('POST', '/v1/account/two-factor/enable', { token: a.tokens.accessToken, body: { challengeId: s.json.challengeId, code: /\b(\d{6})\b/.exec(mails.at(-1)!.text)![1] } });
    const sub = (await env.pool.query('SELECT status FROM newsletter_subscriptions WHERE user_id = $1', [uid.id])).rows[0]?.status;
    const n = mails.length;
    const d = await env.call('POST', '/v1/account/delete', { token: a.tokens.accessToken, body: { password: a.password, confirmPetaliId: uid.petali_id } }); assert.equal(d.status, 200, JSON.stringify(d.json));
    for (const t of ['login_challenges', 'two_factor_recovery_codes', 'login_devices', 'newsletter_subscriptions']) assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [uid.id])).rows[0].n, 0, t);
    assert.equal(sub, 'subscribed', 'the subscription existed before the deletion');
    { const ev = (await env.pool.query('SELECT event, source, user_id FROM newsletter_events ORDER BY id DESC LIMIT 1')).rows[0]; assert.deepEqual([ev.event, ev.source, ev.user_id], ['unsubscribed', 'admin', null], 'consent ended, evidence unlinked'); }
    assert.equal(mails.length, n + 1); assert.match(mails.at(-1)!.subject, /smazán/); assert.equal(mails.at(-1)!.to, a.email);
    assert.equal((await env.call('GET', '/v1/account', { token: a.tokens.accessToken })).status, 401, 'the access token is dead');
    assert.equal((await env.call('POST', '/v1/auth/login', { body: { email: a.email, password: a.password } })).status, 401);
  });
  it('a wrong password deletes nothing and sends no deletion email', async () => {
    const a = await env.register('del3@example.com', STRONG); const uid = (await env.pool.query('SELECT petali_id FROM users WHERE email_normalized = $1', [a.email])).rows[0]; const n = mails.length;
    const d = await env.call('POST', '/v1/account/delete', { token: a.tokens.accessToken, body: { password: 'wrong-Password-1', confirmPetaliId: uid.petali_id } }); assert.ok(d.status >= 400);
    assert.equal(mails.filter((m) => /deleted|smazán/.test(m.subject)).length, mails.slice(0, n).filter((m) => /deleted|smazán/.test(m.subject)).length); assert.equal((await env.call('GET', '/v1/account', { token: a.tokens.accessToken })).status, 200);
  });
});
