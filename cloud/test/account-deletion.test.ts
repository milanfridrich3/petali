import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it, before, after } from 'node:test';
import { createTestEnv, type TestEnv } from './helpers';
import { createFamily, device as familyDevice, errCode, fakeMailer, join, setup, user, type FakeMailer } from './family-helpers';
import { runMaintenance } from '../src/db/maintenance';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const iso = () => new Date().toISOString();
const del = (env: TestEnv, token: string, body: Record<string, unknown>) => env.call('POST', '/v1/account/delete', { token, body });

// Every table that holds a user_id / owner column: nothing may point at a user that no longer exists, and nothing may still point at the deleted one.
async function userReferences(env: TestEnv, userId: string): Promise<Record<string, number>> {
  const cols = (await env.pool.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1 AND column_name IN ('user_id','actor_user_id','target_user_id','invited_by','invitee_user_id','proposed_by','pending_by','created_by','set_by','responded_by')`, [env.schema])).rows;
  const out: Record<string, number> = {};
  for (const c of cols) {
    const n = (await env.pool.query(`SELECT count(*)::int AS n FROM "${c.table_name}" WHERE "${c.column_name}" = $1`, [userId])).rows[0].n as number;
    if (n) out[`${c.table_name}.${c.column_name}`] = n;
  }
  return out;
}
async function danglingForeignKeys(env: TestEnv): Promise<string[]> {
  // A generic orphan scan: for every foreign key, count child rows whose parent is missing.
  const fks = (await env.pool.query(`SELECT c.conrelid::regclass::text AS child, a.attname AS col, c.confrelid::regclass::text AS parent, pa.attname AS pcol
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND c.connamespace = $1::regnamespace AND array_length(c.conkey, 1) = 1`, [env.schema])).rows;
  const bad: string[] = [];
  for (const f of fks) {
    const n = (await env.pool.query(`SELECT count(*)::int AS n FROM ${f.child} x WHERE x."${f.col}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${f.parent} p WHERE p."${f.pcol}" = x."${f.col}")`)).rows[0].n as number;
    if (n) bad.push(`${f.child}.${f.col} -> ${f.parent}: ${n}`);
  }
  return bad;
}

describe('account deletion: complete lifecycle', () => {
  let env: TestEnv; let mailer: FakeMailer;
  before(async () => { mailer = fakeMailer(true); env = await createTestEnv({}, { mailer }); });
  after(async () => { await env.close(); });

  it('creates account + device + cloud data, deletes everything, and the old credentials stop working', async () => {
    const a = await env.register('lifecycle@example.com');
    const t = a.tokens.accessToken;
    const userId = (await env.pool.query('SELECT id FROM users WHERE petali_id = $1', [a.user.petaliId])).rows[0].id as string;
    await env.call('PATCH', '/v1/account/profile', { token: t, body: { displayName: 'Lifecycle' } });
    const clientDeviceId = randomUUID();
    const reg = await env.call('POST', '/v1/sync/devices/register', { token: t, body: { clientDeviceId, name: 'Test PC', platform: 'win32', appVersion: '1.6.0', hardware: { cpu: 'Test CPU', threads: 8, ramGb: 16 } } });
    assert.equal(reg.status, 200, reg.text);
    const dev = { id: reg.json.device.id as string, epoch: reg.json.device.epoch as number };
    const push = await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: dev.id, epoch: dev.epoch, ops: [
      { kind: 'setting', key: 'ui.lang', scope: 'account', clientUpdatedAt: iso(), data: 'en' },
      { kind: 'rollup', key: '2026-12', scope: 'device', clientUpdatedAt: iso(), data: { version: 1, days: {} } }] } });
    assert.equal(push.status, 200, push.text);
    assert.ok((await env.pool.query('SELECT count(*)::int AS n FROM sync_documents WHERE user_id = $1', [userId])).rows[0].n >= 2);
    assert.ok(Object.keys(await userReferences(env, userId)).length >= 4, 'the account owns rows in several tables before deletion');
    // a failed login so a throttle row exists for this email
    await env.call('POST', '/v1/auth/login', { body: { email: a.email, password: 'wrong-password-123' } });

    // confirmations are required and checked BEFORE anything is erased
    assert.equal((await del(env, t, {})).status, 400);
    assert.equal((await del(env, t, { confirmPetaliId: a.user.petaliId })).json.error.code, 'password_required');
    assert.equal((await del(env, t, { password: a.password, confirmPetaliId: 'PTL-AAAA-AAAA-AAAA' })).json.error.code, 'confirmation_mismatch');
    const wrongPw = await del(env, t, { password: 'not-the-password', confirmPetaliId: a.user.petaliId });
    assert.equal(wrongPw.status, 403); assert.equal(errCode(wrongPw), 'invalid_password');
    assert.equal((await del(env, t, { password: a.password, confirmPetaliId: a.user.petaliId, extra: 1 })).status, 400, 'unknown fields are refused');
    assert.equal((await env.call('GET', '/v1/account', { token: t })).status, 200, 'a refused request erases nothing');
    const sentBefore = mailer.sent.length;   // the verification email sent at registration

    const ok = await del(env, t, { password: a.password, confirmPetaliId: a.user.petaliId.toLowerCase() });
    assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.deleted, true); assert.ok(ok.json.deletedAt);

    // 1. account + 2. all account data gone
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [userId])).rows[0].n, 0);
    assert.deepEqual(await userReferences(env, userId), {}, 'no table still references the deleted account');
    for (const table of ['devices', 'sessions', 'sync_documents', 'account_settings', 'security_events', 'external_identities']) {
      assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${table === 'devices' || table === 'sync_documents' ? 'user_id' : 'user_id'} = $1`, [userId])).rows[0].n, 0, table);
    }
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM sync_documents WHERE device_id = $1', [dev.id])).rows[0].n, 0);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM devices WHERE id = $1', [dev.id])).rows[0].n, 0);
    assert.deepEqual(await danglingForeignKeys(env), [], 'no orphaned rows anywhere');
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM login_throttle')).rows[0].n, 0, 'throttle state of the account is gone');

    // 3. authentication no longer works, with every credential the account had
    assert.equal((await env.call('GET', '/v1/account', { token: t })).status, 401, 'old access token');
    assert.equal((await env.call('POST', '/v1/auth/refresh', { body: { refreshToken: a.tokens.refreshToken } })).status, 401, 'old refresh token');
    assert.equal((await env.call('POST', '/v1/auth/login', { body: { email: a.email, password: a.password } })).status, 401, 'login');
    assert.equal((await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: dev.id, epoch: dev.epoch, ops: [] } })).status, 401, 'sync');
    assert.equal((await del(env, t, { password: a.password, confirmPetaliId: a.user.petaliId })).status, 401, 'a repeated deletion with the old token is refused, not a 500');

    // anonymous tombstone only
    const tomb = (await env.pool.query('SELECT * FROM account_deletions')).rows;
    assert.equal(tomb.length, 1); assert.equal(tomb[0].petali_id_hash, sha(a.user.petaliId)); assert.equal(tomb[0].method, 'self_service');
    assert.equal(JSON.stringify(tomb).includes('lifecycle@example.com'), false, 'the tombstone has no email');

    // the notice went out once, with no secrets in it, and the address can register again
    assert.equal(mailer.sent.length, sentBefore + 1); const notice = mailer.sent[mailer.sent.length - 1];
    assert.equal(notice?.to, 'lifecycle@example.com'); assert.match(notice?.subject ?? '', /deleted/);
    assert.equal(/pfi_|token|password/i.test(notice?.text ?? '') && !/password of this email/i.test(notice?.text ?? ''), false, 'no secrets in the notice');
    assert.equal((await env.register('lifecycle@example.com')).email, 'lifecycle@example.com', 'the email address is free again');
  });

  it('is atomic: a failure half-way leaves the account untouched', async () => {
    const a = await env.register();
    const t = a.tokens.accessToken;
    await env.pool.query(`CREATE OR REPLACE FUNCTION fail_tombstone() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END $$ LANGUAGE plpgsql`);
    await env.pool.query('CREATE TRIGGER fail_tombstone BEFORE INSERT ON account_deletions FOR EACH ROW EXECUTE FUNCTION fail_tombstone()');
    try {
      const r = await del(env, t, { password: a.password, confirmPetaliId: a.user.petaliId });
      assert.equal(r.status, 500);
    } finally { await env.pool.query('DROP TRIGGER fail_tombstone ON account_deletions'); }
    assert.equal((await env.call('GET', '/v1/account', { token: t })).status, 200, 'still signed in');
    const again = await del(env, t, { password: a.password, confirmPetaliId: a.user.petaliId });
    assert.equal(again.status, 200, 'and a retry succeeds');
  });

  it('a mail problem never undoes the deletion', async () => {
    const a = await env.register(); mailer.failNext = true;
    assert.equal((await del(env, a.tokens.accessToken, { password: a.password, confirmPetaliId: a.user.petaliId })).status, 200);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM users WHERE petali_id = $1', [a.user.petaliId])).rows[0].n, 0);
  });

  it('requires authentication and only ever deletes the caller', async () => {
    assert.equal((await env.call('POST', '/v1/account/delete', { body: { password: 'x', confirmPetaliId: 'PTL-AAAA-AAAA-AAAA' } })).status, 401);
    const a = await env.register(); const b = await env.register();
    const r = await del(env, a.tokens.accessToken, { password: a.password, confirmPetaliId: b.user.petaliId });   // someone else's Petali ID
    assert.equal(r.status, 400);
    assert.equal((await env.call('GET', '/v1/account', { token: b.tokens.accessToken })).status, 200);
  });

  it('two simultaneous deletions: one wins, the other gets a clean answer, never a 500', async () => {
    const a = await env.register();
    const body = { password: a.password, confirmPetaliId: a.user.petaliId };
    const rs = await Promise.all([del(env, a.tokens.accessToken, body), del(env, a.tokens.accessToken, body)]);
    const codes = rs.map((r) => r.status).sort();
    assert.equal(codes[0], 200); assert.ok([401, 404].includes(codes[1] as number), codes.join());
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM account_deletions WHERE petali_id_hash = $1', [sha(a.user.petaliId)])).rows[0].n, 1);
  });

  it('keeps other accounts and their data intact', async () => {
    const a = await env.register(); const b = await env.register();
    const bid = (await env.pool.query('SELECT id FROM users WHERE petali_id = $1', [b.user.petaliId])).rows[0].id;
    const reg = await env.call('POST', '/v1/sync/devices/register', { token: b.tokens.accessToken, body: { clientDeviceId: randomUUID(), name: 'B PC', platform: 'win32', appVersion: '1.6.0', hardware: {} } });
    assert.equal(reg.status, 200);
    const before = await userReferences(env, bid);
    assert.equal((await del(env, a.tokens.accessToken, { password: a.password, confirmPetaliId: a.user.petaliId })).status, 200);
    assert.deepEqual(await userReferences(env, bid), before);
    assert.equal((await env.call('GET', '/v1/account', { token: b.tokens.accessToken })).status, 200);
  });
});

describe('account deletion: accounts without a password (Google)', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  it('needs the typed Petali ID and a recent sign-in instead of a password', async () => {
    const env2 = await createTestEnv({ ACCESS_TOKEN_TTL_SECONDS: '3600' });
    try {
      const a = await env2.register();
      await env2.pool.query('UPDATE users SET password_usable = false WHERE petali_id = $1', [a.user.petaliId]);
      const missingId = await del(env2, a.tokens.accessToken, { confirmPetaliId: 'PTL-AAAA-AAAA-AAAA' });
      assert.equal(missingId.json.error.code, 'confirmation_mismatch');
      env2.clock.advance(11 * 60_000);
      const old = await del(env2, a.tokens.accessToken, { confirmPetaliId: a.user.petaliId });
      assert.equal(old.status, 403); assert.equal(errCode(old), 'recent_sign_in_required');
      assert.equal((await env2.call('GET', '/v1/account', { token: a.tokens.accessToken })).status, 200, 'nothing was erased');
      const b = await env2.register();
      await env2.pool.query('UPDATE users SET password_usable = false WHERE petali_id = $1', [b.user.petaliId]);
      const fresh = await del(env2, b.tokens.accessToken, { confirmPetaliId: b.user.petaliId });
      assert.equal(fresh.status, 200, fresh.text);
    } finally { await env2.close(); }
  });
});

describe('account deletion: families', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  it('a sole owner: the family ends with the account and leaves no rows behind', async () => {
    const o = await user(env); const f = await createFamily(env, o); const d = await familyDevice(env, o);
    await env.pool.query(`UPDATE family_audit_log SET ip_address = '203.0.113.7' WHERE family_id = $1`, [f.family.id]);
    assert.equal((await del(env, o.token, { password: o.password, confirmPetaliId: o.petaliId })).status, 200);
    for (const t of ['families', 'family_members', 'family_invitations', 'family_devices']) assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 0, t);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM family_audit_log WHERE family_id = $1', [f.family.id])).rows[0].n, 0);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM devices WHERE id = $1', [d.id])).rows[0].n, 0);
    assert.deepEqual(await danglingForeignKeys(env), []);
  });

  it('an owner with other members must hand over first (and nothing is erased)', async () => {
    const s = await setup(env, 1);
    const r = await del(env, s.owner.token, { password: s.owner.password, confirmPetaliId: s.owner.petaliId });
    assert.equal(r.status, 409); assert.equal(errCode(r), 'family_owner_must_transfer');
    assert.equal((await env.call('GET', '/v1/account', { token: s.owner.token })).status, 200);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM family_members WHERE family_id = $1', [s.familyId])).rows[0].n, 2);
  });

  it('a member leaves the family; proposals, invitations, audit ips and pending changes of the deleted account are cleaned up', async () => {
    const s = await setup(env, 1, 1);
    const parent = s.pars[0]!.u; const child = s.kids[0]!;
    const open = await env.call('POST', '/v1/family/invitations', { token: parent.token, body: { petaliId: (await user(env)).petaliId, role: 'child' } });
    assert.equal(open.status, 201, open.text);   // an open invitation sent by the parent
    await env.pool.query(`INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config, status, proposed_by) VALUES ($1,$2,'limit','{}','pending',$3)`, [s.familyId, child.memberId, parent.id]);
    await env.pool.query(`INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config, status, pending_config, pending_by) VALUES ($1,$2,'schedule','{}','active','{"x":1}',$3)`, [s.familyId, child.memberId, parent.id]);
    await env.pool.query(`UPDATE family_audit_log SET ip_address = '203.0.113.9' WHERE actor_user_id = $1`, [parent.id]);
    const r = await del(env, parent.token, { password: parent.password, confirmPetaliId: parent.petaliId });
    assert.equal(r.status, 200, r.text);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM family_members WHERE family_id = $1', [s.familyId])).rows[0].n, 2, 'the rest of the family is intact');
    assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM family_invitations WHERE status = 'pending'`)).rows[0].n, 0);
    assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM family_wellbeing_rules WHERE status = 'pending'`)).rows[0].n, 0);
    const act = (await env.pool.query(`SELECT pending_config, pending_by FROM family_wellbeing_rules WHERE kind = 'schedule'`)).rows[0];
    assert.equal(act.pending_config, null); assert.equal(act.pending_by, null);
    assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM family_audit_log WHERE ip_address = '203.0.113.9'`)).rows[0].n, 0, 'no ip address of the deleted account remains');
    assert.ok((await env.pool.query(`SELECT 1 FROM family_audit_log WHERE action = 'member_left' AND detail->>'reason' = 'account_deleted'`)).rowCount, 'the family sees that a member left');
    assert.deepEqual(await userReferences(env, parent.id), {});
    assert.deepEqual(await danglingForeignKeys(env), []);
  });

  it('invitations addressed to the deleted email are removed', async () => {
    const o = await user(env); await createFamily(env, o);
    const target = await user(env);
    const inv = await env.call('POST', '/v1/family/invitations', { token: o.token, body: { email: target.email, role: 'child' } });
    assert.equal(inv.status, 201, inv.text);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM family_invitations WHERE invitee_email_normalized = $1', [target.email.toLowerCase()])).rows[0].n, 1, 'precondition: an invitation addressed to the email exists');
    assert.equal((await del(env, target.token, { password: target.password, confirmPetaliId: target.petaliId })).status, 200);
    assert.equal((await env.pool.query('SELECT count(*)::int AS n FROM family_invitations WHERE invitee_email_normalized = $1', [target.email.toLowerCase()])).rows[0].n, 0);
  });
});

describe('account deletion: retention', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });
  it('purges anonymous tombstones after 12 months and keeps younger ones', async () => {
    await env.pool.query(`INSERT INTO account_deletions (petali_id_hash, method, deleted_at) VALUES ($1,'self_service', now() - interval '13 months'), ($2,'self_service', now() - interval '2 months')`, [sha('old'), sha('new')]);
    await runMaintenance(env.pool);
    const left = (await env.pool.query('SELECT petali_id_hash FROM account_deletions')).rows.map((x) => x.petali_id_hash);
    assert.deepEqual(left, [sha('new')]);
  });
  it('the tombstone table rejects anything that is not a hash', async () => {
    await assert.rejects(env.pool.query(`INSERT INTO account_deletions (petali_id_hash, method) VALUES ('user@example.com','self_service')`));
    await assert.rejects(env.pool.query(`INSERT INTO account_deletions (petali_id_hash, method) VALUES ($1,'admin')`, [sha('x')]));
  });
});
