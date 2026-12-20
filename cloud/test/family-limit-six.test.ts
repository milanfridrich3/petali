import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { createTestEnv, type TestEnv } from './helpers';
import { loadConfig } from '../src/config/env';
import { call, createFamily, errCode, fakeMailer, user } from './family-helpers';

// The product rule: Petali Family is available to everyone, with no subscription, and a family has at most 6 members.
// The limit is enforced by the server (not the desktop app), under the family lock, so parallel requests cannot exceed it.
describe('family size limit: six members, enforced by the backend', () => {
  let env: TestEnv;
  before(async () => { env = await createTestEnv({ RATE_LIMIT_FAMILY_INVITE_MAX: '100000' }, { mailer: fakeMailer() }); });
  after(async () => { await env.close(); });

  async function join(owner: Awaited<ReturnType<typeof user>>) {
    const k = await user(env);
    const i = await call(env, owner, 'POST', '/invitations', { petaliId: k.petaliId, role: 'child' });
    assert.equal(i.status, 201, i.text);
    const a = await call(env, k, 'POST', `/invitations/${i.json.invitation.id}/accept`);
    assert.equal(a.status, 200, a.text);
    return k;
  }

  it('the default and the maximum are 6; a larger configured value is rejected at start-up', async () => {
    assert.throws(() => loadConfig({ ...process.env, DATABASE_URL: 'postgres://x/y', FAMILY_MAX_MEMBERS: '7' } as never), /FAMILY_MAX_MEMBERS/);
    const owner = await user(env); await createFamily(env, owner);
    for (let n = 0; n < 5; n += 1) await join(owner);
    const fam = await call(env, owner, 'GET', '');
    assert.equal(fam.json.family.memberCount, 6);
  });

  it('a seventh member cannot be invited or added: direct API requests get family_full', async () => {
    const owner = await user(env); await createFamily(env, owner);
    for (let n = 0; n < 5; n += 1) await join(owner);
    const extra = await user(env);
    assert.equal(errCode(await call(env, owner, 'POST', '/invitations', { petaliId: extra.petaliId, role: 'child' })), 'family_full');
    assert.equal(errCode(await call(env, owner, 'POST', '/invitations', { email: 'seventh@example.com', role: 'child' })), 'family_full');
  });

  it('invitations issued earlier cannot be accepted once the family is full (also in parallel): exactly one of two wins the last seat', async () => {
    const owner = await user(env); await createFamily(env, owner);
    for (let n = 0; n < 4; n += 1) await join(owner);
    const a = await user(env); const b = await user(env);
    const ia = await call(env, owner, 'POST', '/invitations', { petaliId: a.petaliId, role: 'child' });
    const ib = await call(env, owner, 'POST', '/invitations', { petaliId: b.petaliId, role: 'child' });
    assert.equal(ia.status, 201); assert.equal(ib.status, 201);
    const [ra, rb] = await Promise.all([
      call(env, a, 'POST', `/invitations/${ia.json.invitation.id}/accept`),
      call(env, b, 'POST', `/invitations/${ib.json.invitation.id}/accept`),
    ]);
    const statuses = [ra.status, rb.status].sort();
    assert.equal(statuses.filter((s) => s === 200).length, 1, `exactly one accept succeeds: ${ra.text} / ${rb.text}`);
    const loser = ra.status === 200 ? rb : ra;
    assert.equal(errCode(loser), 'family_full');
    assert.equal((await call(env, owner, 'GET', '')).json.family.memberCount, 6);
  });

  it('removing a member frees a seat again, and nobody outside the family can change its members', async () => {
    const owner = await user(env); await createFamily(env, owner);
    const kids: Awaited<ReturnType<typeof user>>[] = []; for (let n = 0; n < 5; n += 1) kids.push(await join(owner));
    const stranger = await user(env);
    const list = (await call(env, owner, 'GET', '/members')).json.members;
    const target = list.find((m: { petaliId: string }) => m.petaliId === kids[0]!.petaliId);
    assert.ok(target, 'member listed');
    const denied = await call(env, stranger, 'DELETE', `/members/${target.memberId}`);
    assert.ok([403, 404].includes(denied.status), `a stranger cannot remove a member (got ${denied.status})`);
    const asKid = await call(env, kids[1]!, 'DELETE', `/members/${target.memberId}`);
    assert.equal(asKid.status, 403, 'a child cannot remove another member');
    const ok = await call(env, owner, 'DELETE', `/members/${target.memberId}`);
    assert.ok(ok.status === 200 || ok.status === 204, ok.text);
    await join(owner);
    assert.equal((await call(env, owner, 'GET', '')).json.family.memberCount, 6);
  });
});
