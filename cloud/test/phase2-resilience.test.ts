import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createTestEnv, type TestEnv } from './helpers';

// Petali 1.7.0 Phase 2, backend side of resilience: what makes the desktop client's retries SAFE. The client only repeats a write when the server
// answers a repeat with "nothing new" (see app/account-client.js); these tests pin that behaviour against real PostgreSQL.
let seq = 0;
const newClientDevice = () => `22222222-2222-4222-8222-${String(++seq).padStart(12, '0')}`;
const hw = { cpu: 'x', threads: 4, ramGb: 8 };

describe('duplicate and interrupted requests', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  const setup = async () => {
    const a = await env.register(); const t = a.tokens.accessToken; const clientDeviceId = newClientDevice();
    const d = await env.call('POST', '/v1/sync/devices/register', { token: t, body: { clientDeviceId, name: 'PC', platform: 'win32', appVersion: '1.7.0', hardware: hw } });
    assert.equal(d.status, 200, d.text);
    return { a, t, clientDeviceId, device: d.json.device as { id: string; epoch: number } };
  };
  const op = (day: string, ms: number) => ({ kind: 'day', key: day, scope: 'device', clientUpdatedAt: new Date(env.clock.now).toISOString(), data: { version: 1, dayKey: day, activeMs: ms, sessions: [{ start: 1, end: 2, activeMs: ms }] } });

  it('registering the same computer twice gives the same computer, not a second one', async () => {
    const { a, t, device, clientDeviceId } = await setup();
    const again = await env.call('POST', '/v1/sync/devices/register', { token: t, body: { clientDeviceId, name: 'PC', platform: 'win32', appVersion: '1.7.0', hardware: hw } });
    assert.equal(again.status, 200); assert.equal(again.json.device.id, device.id);
    assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM devices WHERE user_id = (SELECT id FROM users WHERE petali_id = $1)`, [a.user.petaliId])).rows[0].n, 1);
  });

  it('a push repeated after a lost answer changes nothing: no second record, no new sequence number, no extra quota', async () => {
    const { t, device } = await setup();
    const body = { deviceId: device.id, epoch: device.epoch, ops: [op('2026-01-01', 5000), op('2026-01-02', 7000)] };
    const p1 = await env.call('POST', '/v1/sync/push', { token: t, body }); assert.equal(p1.status, 200, p1.text);
    assert.deepEqual(p1.json.results.map((r: any) => r.outcome), ['applied', 'applied']);
    const p2 = await env.call('POST', '/v1/sync/push', { token: t, body }); assert.equal(p2.status, 200);
    assert.deepEqual(p2.json.results.map((r: any) => r.outcome), ['unchanged', 'unchanged']); assert.ok(p2.json.results.every((r: any) => r.seq === undefined));
    assert.equal(p2.json.quota.usedBytes, p1.json.quota.usedBytes);
    const n = (await env.pool.query(`SELECT count(*)::int AS n FROM sync_documents WHERE user_id = (SELECT user_id FROM devices WHERE id = $1)`, [device.id])).rows[0].n; assert.equal(n, 2);
  });

  it('an interrupted synchronisation resumes: resending the whole batch applies only what had not arrived', async () => {
    const { t, device } = await setup();
    const first = [op('2026-02-01', 1000)]; const all = [...first, op('2026-02-02', 2000), op('2026-02-03', 3000)];
    assert.equal((await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: device.id, epoch: device.epoch, ops: first } })).status, 200);       // the connection died after this chunk
    const resume = await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: device.id, epoch: device.epoch, ops: all } });
    assert.deepEqual(resume.json.results.map((r: any) => r.outcome), ['unchanged', 'applied', 'applied']);
    const rows = (await env.pool.query(`SELECT doc_key FROM sync_documents WHERE user_id = (SELECT user_id FROM devices WHERE id = $1) AND kind = 'day' ORDER BY doc_key`, [device.id])).rows;
    assert.deepEqual(rows.map((r: any) => r.doc_key), ['2026-02-01', '2026-02-02', '2026-02-03']);
  });

  it('a stale computer epoch is refused (it never overwrites newer data), and the client can tell that from an outage', async () => {
    const { t, device } = await setup();
    const r = await env.call('POST', '/v1/sync/push', { token: t, body: { deviceId: device.id, epoch: device.epoch + 5, ops: [op('2026-03-01', 1)] } });
    assert.ok(r.status >= 400 && r.status < 500, r.text); assert.ok(r.json.error && typeof r.json.error.code === 'string');
  });
});

describe('sessions: expiry and recovery', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });
  const refresh = (refreshToken: string, nextRefreshToken?: string) => env.call('POST', '/v1/auth/refresh', { body: { refreshToken, ...(nextRefreshToken ? { nextRefreshToken } : {}) } });

  it('an expired access token is a plain 401; the refresh token brings a working session back without signing in again', async () => {
    const a = await env.register();
    env.clock.advance(20 * 60_000);
    assert.equal((await env.call('GET', '/v1/account', { token: a.tokens.accessToken })).status, 401);
    const r = await refresh(a.tokens.refreshToken); assert.equal(r.status, 200, r.text);
    assert.equal((await env.call('GET', '/v1/account', { token: r.json.tokens.accessToken })).status, 200);
  });

  it('a refresh whose answer was lost can be repeated with the same proposal and returns the same session (no logout, no second session)', async () => {
    const a = await env.register(); const next = 'ptr_' + 'a'.repeat(43);
    const r1 = await refresh(a.tokens.refreshToken, next); assert.equal(r1.status, 200, r1.text);
    const r2 = await refresh(a.tokens.refreshToken, next); assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.tokens.refreshToken, r1.json.tokens.refreshToken);
    assert.equal((await env.pool.query(`SELECT count(*)::int AS n FROM sessions WHERE user_id = (SELECT id FROM users WHERE petali_id = $1) AND revoked_at IS NULL`, [a.user.petaliId])).rows[0].n, 1);
  });

  it('a session idle for longer than its limit ends for good with a clear 401 (the client then asks for a new sign-in, not a retry)', async () => {
    const a = await env.register(); env.clock.advance(400 * 86_400_000);
    const r = await refresh(a.tokens.refreshToken); assert.equal(r.status, 401); assert.equal(typeof r.json.error.code, 'string');
  });

  it('a stolen old refresh token (used after rotation without a proposal) ends the session, so retries are only safe WITH a proposal', async () => {
    const a = await env.register(); const first = await refresh(a.tokens.refreshToken); assert.equal(first.status, 200);
    const reuse = await refresh(a.tokens.refreshToken); assert.equal(reuse.status, 401);
  });
});

import { isTransientDatabaseError } from '../src/http/middleware';

describe('a database that is waking up or unreachable', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv(); });
  after(async () => { await env.close(); });

  it('recognises temporary connection problems and nothing else', () => {
    for (const e of [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), Object.assign(new Error('x'), { code: '57P03' }), Object.assign(new Error('x'), { code: '08006' }), new Error('timeout exceeded when trying to connect'), new Error('Connection terminated unexpectedly'), new Error('the database system is starting up')]) assert.equal(isTransientDatabaseError(e), true, String(e.message));
    for (const e of [new Error('syntax error'), Object.assign(new Error('dup'), { code: '23505' }), Object.assign(new Error('x'), { code: '42P01' }), null, 'text', undefined]) assert.equal(isTransientDatabaseError(e), false);
  });

  it('answers 503 + Retry-After + a stable code (the client retries it and never mistakes it for a refusal or a bug), then recovers by itself', async () => {
    const a = await env.register(); const real = env.pool.query.bind(env.pool);
    (env.pool as any).query = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }); };
    try {
      const r = await env.call('GET', '/v1/account', { token: a.tokens.accessToken });
      assert.equal(r.status, 503, r.text); assert.equal(r.json.error.code, 'database_unavailable'); assert.equal(r.headers.get('retry-after'), '5');
      assert.ok(!r.text.includes('10.0.0.1') && !r.text.includes('ECONNREFUSED'), 'no connection detail reaches the client');
    } finally { (env.pool as any).query = real; }
    assert.equal((await env.call('GET', '/v1/account', { token: a.tokens.accessToken })).status, 200);       // the database is back: the same request works
  });

  it('an ordinary bug is still a generic 500, not a 503', async () => {
    const a = await env.register(); const real = env.pool.query.bind(env.pool);
    (env.pool as any).query = async () => { throw new Error('relation does not exist'); };
    try { const r = await env.call('GET', '/v1/account', { token: a.tokens.accessToken }); assert.equal(r.status, 500); assert.equal(r.json.error.code, 'internal_error'); } finally { (env.pool as any).query = real; }
  });
});
