import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ageOn, classify, parseDateOfBirth } from '../src/lib/age-policy';
import { createTestEnv, STRONG, type TestEnv } from './helpers';
import { errCode, createFamily, call as fcall } from './family-helpers';

// Petali 1.7.0 Phase 2: date of birth, account classification, parental consent. Real PostgreSQL through the real HTTP API.
const POLICY = { consentAge: 15, adultAge: 18 };
const D = (s: string) => new Date(`${s}T12:00:00Z`);

// A date of birth that makes a person exactly `years` old (and 100 days) at the test clock.
const dobFor = (env: TestEnv, years: number) => { const d = new Date(env.clock.now); d.setUTCFullYear(d.getUTCFullYear() - years); d.setUTCDate(d.getUTCDate() - 100); return d.toISOString().slice(0, 10); };

describe('age policy (pure)', () => {
  it('validates real calendar dates only', () => {
    const now = D('2026-12-04');
    assert.deepEqual(parseDateOfBirth('2010-05-17', now), { ok: true, value: '2010-05-17' });
    assert.equal((parseDateOfBirth('2012-02-29', now) as any).ok, true);         // a real leap day
    for (const [v, why] of [['2011-02-29', 'invalid_date'], ['2010-13-01', 'invalid_date'], ['2010-00-10', 'invalid_date'], ['2010-04-31', 'invalid_date'], ['2026-12-05', 'future'], ['2027-01-01', 'future'], ['1899-12-31', 'too_old'], ['17.05.2010', 'format'], ['2010-5-7', 'format'], ['', 'format'], ['2010-05-17T00:00:00Z', 'format']] as const) {
      const r = parseDateOfBirth(v, now); assert.equal(r.ok, false, v); assert.equal((r as any).reason, why, v);
    }
    assert.equal((parseDateOfBirth(20100517 as any, now) as any).reason, 'format');
    assert.equal(parseDateOfBirth('2026-12-04', now).ok, true);                  // born today is a valid (if unlikely) date
  });
  it('counts whole years on the exact birthday', () => {
    assert.equal(ageOn('2011-12-04', D('2026-12-03')), 14);
    assert.equal(ageOn('2011-12-04', D('2026-12-04')), 15);
    assert.equal(ageOn('2011-12-04', D('2027-12-03')), 15);
    assert.equal(ageOn('2008-12-04', D('2026-12-04')), 18);
  });
  it('treats 29 February as 1 March in years without one (never older than the person is)', () => {
    assert.equal(ageOn('2012-02-29', D('2027-02-28')), 14);
    assert.equal(ageOn('2012-02-29', D('2027-03-01')), 15);
    assert.equal(ageOn('2012-02-29', D('2028-02-28')), 15);
    assert.equal(ageOn('2012-02-29', D('2028-02-29')), 16);
  });
  it('classifies child / minor / adult / unknown from the thresholds, not from one fixed age', () => {
    const now = D('2026-12-04');
    const c = (dob: string | null) => classify(dob, now, POLICY);
    assert.deepEqual([c('2011-12-05').accountType, c('2011-12-05').ageBand, c('2011-12-05').consentRequired], ['child', 'child', true]);           // 14 years, 364 days
    assert.deepEqual([c('2011-12-04').accountType, c('2011-12-04').ageBand, c('2011-12-04').consentRequired], ['standard', 'minor', false]);     // exactly 15
    assert.equal(c('2009-12-05').ageBand, 'minor');                                                                                               // 16
    assert.equal(c('2008-12-04').ageBand, 'adult');                                                                                               // exactly 18
    assert.equal(c('2008-12-05').canApproveChildren, false);
    assert.equal(c('2008-12-04').canApproveChildren, true);
    assert.deepEqual([c(null).accountType, c(null).ageBand, c(null).consentRequired, c(null).canAdministerFamily], ['standard', 'unknown', false, true]);   // a legacy account is never a child
    const strict = classify('2011-12-05', now, { consentAge: 16, adultAge: 18 });
    assert.equal(strict.consentRequired, true); assert.equal(classify('2010-12-04', now, { consentAge: 16, adultAge: 18 }).consentRequired, false);   // thresholds are configuration
  });
});

describe('Petali ID registration with a date of birth', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  it('stores a valid date, and never returns or logs it', async () => {
    const dob = '1987-03-21';
    const email = 'dob-ok@example.com';
    const r = await env.call('POST', '/v1/auth/register', { body: { email, password: STRONG, dateOfBirth: dob } });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.user.accountType, 'standard'); assert.equal(r.json.user.ageBand, 'adult'); assert.equal(r.json.user.consentRequired, false);
    assert.ok(!r.text.includes(dob) && !r.text.includes('1987'), 'the response does not contain the date of birth');
    const stored = (await env.pool.query(`SELECT to_char(date_of_birth, 'YYYY-MM-DD') AS d FROM users WHERE email_normalized = $1`, [email])).rows[0].d;
    assert.equal(stored, dob);
    const me = await env.call('GET', '/v1/account', { token: r.json.tokens.accessToken }); assert.ok(!me.text.includes('1987-03-21') && !('dateOfBirth' in me.json.user));
    const st = await env.call('GET', '/v1/consent/status', { token: r.json.tokens.accessToken }); assert.ok(!st.text.includes('1987'));
    assert.ok(!env.logLines.join('').includes(dob), 'logs never contain the date of birth');
  });

  it('rejects invalid, impossible and future dates and creates nothing', async () => {
    const today = new Date(env.clock.now).toISOString().slice(0, 10);
    const future = new Date(env.clock.now + 2 * 86_400_000).toISOString().slice(0, 10);
    for (const bad of ['2011-02-29', '2010-13-40', future, '1850-01-01', '10/05/2010', 'yesterday', '2010-05-1']) {
      const r = await env.call('POST', '/v1/auth/register', { body: { email: `bad-${Math.random().toString(36).slice(2)}@example.com`, password: STRONG, dateOfBirth: bad } });
      assert.equal(r.status, 400, `${bad}: ${r.text}`); assert.ok(['invalid_date_of_birth', 'validation_failed'].includes(errCode(r)), bad);
    }
    assert.equal((await env.call('POST', '/v1/auth/register', { body: { email: 'today@example.com', password: STRONG, dateOfBirth: today } })).status, 201);
    const n = (await env.pool.query(`SELECT count(*)::int AS n FROM users WHERE email_normalized LIKE 'bad-%'`)).rows[0].n; assert.equal(n, 0);
  });

  it('classifies a child account at registration and keeps it restricted', async () => {
    const r = await env.call('POST', '/v1/auth/register', { body: { email: 'kid@example.com', password: STRONG, dateOfBirth: dobFor(env, 12) } });
    assert.equal(r.status, 201); assert.equal(r.json.user.accountType, 'child'); assert.equal(r.json.user.consentRequired, true);
    const t = r.json.tokens.accessToken;
    for (const p of ['/v1/sync/devices', '/v1/devices', '/v1/family']) { const x = await env.call('GET', p, { token: t }); assert.equal(x.status, 403, `${p} ${x.text}`); assert.equal(errCode(x), 'parental_consent_required'); }
    assert.equal((await env.call('GET', '/v1/account', { token: t })).status, 200);                                 // the account itself stays usable
    const st = (await env.call('GET', '/v1/consent/status', { token: t })).json;
    assert.deepEqual([st.accountType, st.consentRequired, st.status, st.verified, st.restricted], ['child', true, 'none', false, true]);
  });

  it('a teen between the consent age and adulthood has no consent step but cannot administer a family', async () => {
    const r = await env.call('POST', '/v1/auth/register', { body: { email: 'teen@example.com', password: STRONG, dateOfBirth: dobFor(env, 16) } });
    assert.equal(r.json.user.ageBand, 'minor'); assert.equal(r.json.user.consentRequired, false);
    assert.equal((await env.call('GET', '/v1/family', { token: r.json.tokens.accessToken })).status, 200);
    const mk = await env.call('POST', '/v1/family', { token: r.json.tokens.accessToken, body: { name: 'Teens' } });
    assert.equal(mk.status, 403); assert.equal(errCode(mk), 'not_an_adult_account');
  });
});

describe('existing and older-client accounts keep working', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  it('a legacy account (no date of birth, nothing required) is unrestricted and unclassified', async () => {
    const a = await env.register();
    await env.pool.query('UPDATE users SET date_of_birth = NULL, dob_required = false');          // the shape of every account created before this release
    const t = a.tokens.accessToken;
    assert.equal((await env.call('GET', '/v1/family', { token: t })).status, 200);
    const me = await env.call('GET', '/v1/account', { token: t }); assert.equal(me.json.user.ageBand, 'unknown'); assert.equal(me.json.user.accountType, 'standard');
    assert.equal((await env.call('POST', '/v1/auth/login', { body: { email: a.email, password: a.password } })).status, 200);
    const st = (await env.call('GET', '/v1/consent/status', { token: t })).json; assert.equal(st.restricted, false); assert.equal(st.status, 'not_required');
  });

  it('a client that sends no date of birth still registers, but cloud features wait for it; the date can be given once', async () => {
    const r = await env.call('POST', '/v1/auth/register', { body: { email: 'old-client@example.com', password: STRONG } });
    assert.equal(r.status, 201); assert.equal(r.json.user.dateOfBirthMissing, true);
    const t = r.json.tokens.accessToken;
    const blocked = await env.call('GET', '/v1/devices', { token: t }); assert.equal(blocked.status, 403); assert.equal(errCode(blocked), 'date_of_birth_required');
    assert.equal((await env.call('PUT', '/v1/consent/date-of-birth', { token: t, body: { dateOfBirth: '2030-01-01' } })).status, 400);
    const ok = await env.call('PUT', '/v1/consent/date-of-birth', { token: t, body: { dateOfBirth: '1980-06-30' } });
    assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.restricted, false); assert.ok(!ok.text.includes('1980'));
    assert.equal((await env.call('GET', '/v1/devices', { token: t })).status, 200);
    const again = await env.call('PUT', '/v1/consent/date-of-birth', { token: t, body: { dateOfBirth: '2015-06-30' } });
    assert.equal(again.status, 409); assert.equal(errCode(again), 'date_of_birth_already_set');   // cannot be edited to dodge the consent step
  });

  it('a legacy account that gives a child date of birth becomes restricted until consent exists', async () => {
    const a = await env.register(); await env.pool.query('UPDATE users SET date_of_birth = NULL WHERE email_normalized = $1', [a.email]);
    const r = await env.call('PUT', '/v1/consent/date-of-birth', { token: a.tokens.accessToken, body: { dateOfBirth: dobFor(env, 10) } });
    assert.equal(r.status, 200); assert.equal(r.json.status, 'none'); assert.equal(r.json.restricted, true);
    assert.equal((await env.call('GET', '/v1/devices', { token: a.tokens.accessToken })).status, 403);
  });
});

describe('parental consent', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  const verified = (email: string) => env.pool.query('UPDATE users SET email_verified_at = now() WHERE email_normalized = $1', [email.toLowerCase()]);
  const adult = async (verify = true) => { const a = await env.register(undefined, undefined, { dateOfBirth: dobFor(env, 40) }); if (verify) await verified(a.email); return a; };
  const child = async (years = 11) => env.register(undefined, undefined, { dateOfBirth: dobFor(env, years) });
  const ask = async (c: { tokens: any }) => { const r = await env.call('POST', '/v1/consent/request', { token: c.tokens.accessToken }); assert.equal(r.status, 201, r.text); return r.json as { code: string; status: string; verified: boolean; expiresAt: string }; };
  const approve = (p: { tokens: any }, code: string) => env.call('POST', '/v1/consent/approve', { token: p.tokens.accessToken, body: { code } });
  // access tokens live 15 minutes on the test clock: after moving the clock far ahead, sign in again
  const relog = async (c: any) => { const r = await env.call('POST', '/v1/auth/login', { body: { email: c.email, password: c.password } }); assert.equal(r.status, 200, r.text); c.tokens = r.json.tokens; return c; };
  const usable = async (c: { tokens: any }) => (await env.call('GET', '/v1/devices', { token: c.tokens.accessToken })).status;

  it('an unanswered request is NOT verified consent and unlocks nothing; the code is never stored', async () => {
    const c = await child(); const r = await ask(c);
    assert.equal(r.status, 'requested'); assert.equal(r.verified, false); assert.match(r.code, /^PAR-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const st = (await env.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json; assert.equal(st.status, 'requested'); assert.equal(st.verified, false); assert.equal(st.restricted, true);
    assert.equal(await usable(c), 403);
    const rows = (await env.pool.query('SELECT code_hash FROM parental_consents')).rows; assert.ok(rows.every((x: any) => x.code_hash !== r.code && /^[0-9a-f]{64}$/.test(x.code_hash)));
  });

  it('only a signed-in, adult, email-verified account can approve, and approval is what unlocks the child', async () => {
    const c = await child(); const { code } = await ask(c);
    const unverifiedParent = await adult(false); const a1 = await approve(unverifiedParent, code); assert.equal(a1.status, 403); assert.equal(errCode(a1), 'email_not_verified');
    const teen = await env.register(undefined, undefined, { dateOfBirth: dobFor(env, 16) }); await verified(teen.email);
    const a2 = await approve(teen, code); assert.equal(a2.status, 403); assert.equal(errCode(a2), 'approver_not_adult');
    const legacy = await env.register(); await env.pool.query('UPDATE users SET date_of_birth = NULL, email_verified_at = now() WHERE email_normalized = $1', [legacy.email]);
    assert.equal(errCode(await approve(legacy, code)), 'approver_not_adult');                            // an account with no date of birth cannot vouch for a child
    assert.equal((await env.call('POST', '/v1/consent/approve', { body: { code } })).status, 401);        // no session, no approval
    assert.equal(await usable(c), 403);
    const parent = await adult(); const ok = await approve(parent, code);
    assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.status, 'approved'); assert.equal(ok.json.verified, true); assert.equal(ok.json.child.petaliId, c.user.petaliId);
    assert.equal(await usable(c), 200);
    assert.equal((await env.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json.verified, true);
    assert.equal(errCode(await approve(parent, code)), 'consent_request_not_found');                          // the code was consumed: neither the same nor another adult can use it again
    assert.equal(errCode(await approve(await adult(), code)), 'consent_request_not_found');
    const kids = (await env.call('GET', '/v1/consent/children', { token: parent.tokens.accessToken })).json.children; assert.equal(kids.length, 1); assert.equal(kids[0].petaliId, c.user.petaliId);
  });

  it('a child cannot approve itself, and a malformed code is just "not found"', async () => {
    const c = await child(); const { code } = await ask(c);
    assert.equal((await approve(c, code)).status, 403);
    assert.equal(errCode(await approve(await adult(), 'PAR-0000-0000')), 'consent_request_not_found');
    assert.equal((await env.call('POST', '/v1/consent/approve', { token: (await adult()).tokens.accessToken, body: { code: 'x' } })).status, 400);
  });

  it('rejected consent keeps the child restricted, and the child may ask again', async () => {
    const c = await child(); const { code } = await ask(c); const p = await adult();
    const r = await env.call('POST', '/v1/consent/reject', { token: p.tokens.accessToken, body: { code } });
    assert.equal(r.status, 200); assert.equal(r.json.status, 'rejected'); assert.equal(r.json.verified, false);
    assert.equal((await env.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json.status, 'rejected');
    assert.equal(await usable(c), 403);
    assert.equal(errCode(await approve(p, code)), 'consent_request_not_found');                          // a rejected code is dead
    const second = await ask(c); assert.equal((await approve(p, second.code)).status, 200); assert.equal(await usable(c), 200);
  });

  it('an unanswered request expires; an expired code cannot be approved; a new code works', async () => {
    const c = await child(); const first = await ask(c); const p = await adult();
    env.clock.advance(8 * 86_400_000); await relog(c); await relog(p);
    assert.equal((await env.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json.status, 'expired');
    const exp = await approve(p, first.code); assert.equal(exp.status, 410); assert.equal(errCode(exp), 'consent_request_expired');
    assert.equal(await usable(c), 403);
    const second = await ask(c); assert.notEqual(second.code, first.code); assert.equal((await approve(p, second.code)).status, 200); assert.equal(await usable(c), 200);
  });

  it('asking again replaces the older open code; an approved child cannot request again', async () => {
    const c = await child(); const a = await ask(c); const b = await ask(c); const p = await adult();
    assert.equal(errCode(await approve(p, a.code)), 'consent_request_not_found');
    assert.equal((await approve(p, b.code)).status, 200);
    const again = await env.call('POST', '/v1/consent/request', { token: c.tokens.accessToken }); assert.equal(again.status, 409); assert.equal(errCode(again), 'consent_already_approved');
    const adultRequest = await env.call('POST', '/v1/consent/request', { token: p.tokens.accessToken }); assert.equal(errCode(adultRequest), 'consent_not_required');
  });

  it('withdrawal by the approving parent restricts the child again and deletes nothing; others cannot withdraw', async () => {
    const c = await child(); const p = await adult(); await approve(p, (await ask(c)).code);
    const dev = await env.call('POST', '/v1/sync/devices/register', { token: c.tokens.accessToken, body: { clientDeviceId: '11111111-1111-4111-8111-111111111111', name: 'PC', platform: 'win32', appVersion: '1.7.0', hardware: { cpu: 'x', threads: 4, ramGb: 8 } } }); assert.equal(dev.status, 200, dev.text);
    const other = await adult(); assert.equal((await env.call('POST', '/v1/consent/withdraw', { token: other.tokens.accessToken, body: { childPetaliId: c.user.petaliId } })).status, 404);
    assert.equal(await usable(c), 200);
    const w = await env.call('POST', '/v1/consent/withdraw', { token: p.tokens.accessToken, body: { childPetaliId: c.user.petaliId } }); assert.equal(w.status, 200); assert.equal(w.json.status, 'withdrawn');
    assert.equal(await usable(c), 403);
    assert.equal((await env.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json.status, 'withdrawn');
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM devices WHERE user_id = (SELECT id FROM users WHERE petali_id = $1)', [c.user.petaliId])).rows[0].n, 1);   // data kept
    assert.equal((await env.call('GET', '/v1/consent/children', { token: p.tokens.accessToken })).json.children[0].status, 'withdrawn');
    const renewed = await ask(c); assert.equal((await approve(other, renewed.code)).status, 200); assert.equal(await usable(c), 200);     // another adult can approve afterwards
  });

  it('deleting the approving parent\'s account withdraws consent; deleting the child removes its consent rows', async () => {
    const c = await child(); const p = await adult(); await approve(p, (await ask(c)).code); assert.equal(await usable(c), 200);
    const del = await env.call('POST', '/v1/account/delete', { token: p.tokens.accessToken, body: { password: p.password, confirmPetaliId: p.user.petaliId } }); assert.equal(del.status, 200, del.text);
    assert.equal(await usable(c), 403);
    const row = (await env.pool.query('SELECT status, withdrawn_reason, parent_user_id FROM parental_consents WHERE child_user_id = (SELECT id FROM users WHERE petali_id = $1)', [c.user.petaliId])).rows[0];
    assert.deepEqual([row.status, row.withdrawn_reason, row.parent_user_id], ['withdrawn', 'parent_account_deleted', null]);
    const c2 = await child(); const p2 = await adult(); await approve(p2, (await ask(c2)).code);
    const del2 = await env.call('POST', '/v1/account/delete', { token: c2.tokens.accessToken, body: { password: c2.password, confirmPetaliId: c2.user.petaliId } }); assert.equal(del2.status, 200, del2.text);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM parental_consents WHERE parent_user_id = (SELECT id FROM users WHERE petali_id = $1)', [p2.user.petaliId])).rows[0].n, 0);
  });

  it('a configured validity period makes an approval expire and need renewing', async () => {
    const e2 = await createTestEnv({ PARENTAL_CONSENT_VALIDITY_DAYS: '30' });
    try {
      const c = await e2.register(undefined, undefined, { dateOfBirth: dobFor(e2, 9) }); const p = await e2.register(undefined, undefined, { dateOfBirth: dobFor(e2, 40) });
      await e2.pool.query('UPDATE users SET email_verified_at = now() WHERE email_normalized = $1', [p.email.toLowerCase()]);
      const code = (await e2.call('POST', '/v1/consent/request', { token: c.tokens.accessToken })).json.code;
      assert.equal((await e2.call('POST', '/v1/consent/approve', { token: p.tokens.accessToken, body: { code } })).status, 200);
      assert.equal((await e2.call('GET', '/v1/devices', { token: c.tokens.accessToken })).status, 200);
      e2.clock.advance(31 * 86_400_000);
      { const l = await e2.call('POST', '/v1/auth/login', { body: { email: c.email, password: c.password } }); assert.equal(l.status, 200); c.tokens = l.json.tokens; }
      assert.equal((await e2.call('GET', '/v1/devices', { token: c.tokens.accessToken })).status, 403);
      assert.equal((await e2.call('GET', '/v1/consent/status', { token: c.tokens.accessToken })).json.status, 'expired');
      const renewed = await e2.call('POST', '/v1/consent/request', { token: c.tokens.accessToken }); assert.equal(renewed.status, 201, renewed.text);
    } finally { await e2.close(); }
  });

  it('thresholds are configuration: a higher consent age makes a 15-year-old a child', async () => {
    const e2 = await createTestEnv({ AGE_CONSENT_AGE: '16' });
    try { const r = await e2.call('POST', '/v1/auth/register', { body: { email: 'fifteen@example.com', password: STRONG, dateOfBirth: dobFor(e2, 15) } }); assert.equal(r.json.user.accountType, 'child'); } finally { await e2.close(); }
  });
});

describe('child accounts and Petali Family', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });
  const mk = async (years: number, verify = false) => { const a = await env.register(undefined, undefined, { dateOfBirth: dobFor(env, years) }); if (verify) await env.pool.query('UPDATE users SET email_verified_at = now() WHERE email_normalized = $1', [a.email.toLowerCase()]); return { token: a.tokens.accessToken, petaliId: a.user.petaliId, tokens: a.tokens, email: a.email, password: a.password }; };

  it('a child cannot join a family before consent, can after it; never as a parent; removal keeps the consent', async () => {
    const parent = await mk(40, true); await createFamily(env, parent as any);
    const child = await mk(10);
    const inv = await fcall(env, parent, 'POST', '/invitations', { petaliId: child.petaliId, role: 'child' }); assert.equal(inv.status, 201, inv.text);
    const early = await fcall(env, child, 'POST', `/invitations/received`); void early;
    assert.equal((await fcall(env, child, 'POST', `/invitations/${inv.json.invitation.id}/accept`)).status, 403);                         // blocked by the consent gate
    const code = (await env.call('POST', '/v1/consent/request', { token: child.token })).json.code;
    assert.equal((await env.call('POST', '/v1/consent/approve', { token: parent.token, body: { code } })).status, 200);
    const acc = await fcall(env, child, 'POST', `/invitations/${inv.json.invitation.id}/accept`); assert.equal(acc.status, 200, acc.text); assert.equal(acc.json.me.role, 'child');
    const mid = acc.json.me.memberId;
    const rm = await fcall(env, parent, 'DELETE', `/members/${mid}`); assert.equal(rm.status, 200, rm.text);
    assert.equal((await env.call('GET', '/v1/devices', { token: child.token })).status, 200);                                            // still approved: consent is not tied to one family
    assert.equal((await env.call('GET', '/v1/consent/status', { token: child.token })).json.verified, true);
  });

  it('under-18 accounts cannot be invited as, or promoted to, parents', async () => {
    const owner = await mk(40, true); const fam = await createFamily(env, owner as any); void fam;
    const teen = await mk(16);
    const asParent = await fcall(env, owner, 'POST', '/invitations', { petaliId: teen.petaliId, role: 'parent' }); assert.equal(asParent.status, 201, asParent.text);
    const acc = await fcall(env, teen, 'POST', `/invitations/${asParent.json.invitation.id}/accept`); assert.equal(acc.status, 403); assert.equal(errCode(acc), 'not_an_adult_account');
    assert.equal((await fcall(env, owner, 'POST', `/invitations/${asParent.json.invitation.id}/revoke`)).status, 200);
    const asChild = await fcall(env, owner, 'POST', '/invitations', { petaliId: teen.petaliId, role: 'child' });
    const ok = await fcall(env, teen, 'POST', `/invitations/${asChild.json.invitation.id}/accept`); assert.equal(ok.status, 200, ok.text);
    const promote = await fcall(env, owner, 'PATCH', `/members/${ok.json.me.memberId}`, { role: 'parent' }); assert.equal(promote.status, 403); assert.equal(errCode(promote), 'not_an_adult_account');
  });
});

describe('web Petali ID registration with a date of birth', () => {
  let env: TestEnv;
  const ORIGIN = 'https://petali.netlify.app'; const WEB = { origin: ORIGIN, 'x-petali-web': '1' };
  before(async () => { env = await createTestEnv({ WEB_ALLOWED_ORIGINS: ORIGIN }); });
  after(async () => { await env.close(); });
  it('stores the date, classifies the account, never returns the date, and rejects invalid and future dates', async () => {
    const ok = await env.call('POST', '/v1/web/session/register', { headers: WEB, body: { email: 'web-dob@example.com', password: STRONG, dateOfBirth: '1991-07-09' } });
    assert.equal(ok.status, 201, ok.text); assert.equal(ok.json.user.ageBand, 'adult'); assert.ok(!ok.text.includes('1991'));
    const kid = await env.call('POST', '/v1/web/session/register', { headers: WEB, body: { email: 'web-kid@example.com', password: STRONG, dateOfBirth: dobFor(env, 9) } });
    assert.equal(kid.status, 201); assert.equal(kid.json.user.accountType, 'child'); assert.equal(kid.json.user.consentRequired, true);
    for (const bad of ['2011-02-30', '2999-01-01', 'soon']) { const r = await env.call('POST', '/v1/web/session/register', { headers: WEB, body: { email: `w-${Math.random().toString(36).slice(2)}@example.com`, password: STRONG, dateOfBirth: bad } }); assert.equal(r.status, 400, bad); }
    assert.ok(!env.logLines.join('').includes('1991-07-09'));
  });
});
