import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { createTestEnv, type TestEnv } from './helpers';
import { KINDS } from '../src/modules/sync/kinds';
import { errCode } from './family-helpers';
import { ALL_SHARED, call, dayAgo, device, family, putDoc, q, shareWith, user, type Fam } from './family-dashboard-helpers';

let env: TestEnv;
function useEnv() { before(async () => { env = await createTestEnv({ RATE_LIMIT_REGISTER_MAX: '100000', RATE_LIMIT_LOGIN_MAX: '100000', RATE_LIMIT_GENERAL_MAX: '1000000', RATE_LIMIT_FAMILY_INVITE_MAX: '100000' }); }); after(async () => { await env.close(); }); }
const W = '/wellbeing';
const LIMIT = { kind: 'limit', config: { scope: 'total', minutes: 120 } };
const wdoc = (day: string, limits: { exceeded: boolean }[], breaks = { reminders: 0, dismissed: 0, taken: 0 }, viol = 0) => ({ version: 1, dayKey: day, activeMs: 1000, limits: limits.map((l, i) => ({ ruleId: `r${i}`, scope: 'total', limitMs: 1, usedMs: 2, exceeded: l.exceeded, warned: true })), breaks, schedules: viol ? [{ ruleId: 's', violationMs: viol }] : [] });

describe('wellbeing rules: ownership and consent', () => {
  useEnv();
  it('a member creates, changes and removes their own rules directly; they are active at once', async () => {
    const f = await family(env); const k = f.kids[0]!;
    const c = await call(env, k.u, 'POST', `${W}/rules`, LIMIT); assert.equal(c.status, 201, c.text);
    assert.equal(c.json.status, 'active'); assert.equal(c.json.origin, 'self');
    const u = await call(env, k.u, 'PUT', `${W}/rules/${c.json.id}`, { config: { scope: 'total', minutes: 90 } }); assert.equal(u.status, 200, u.text);
    assert.equal(u.json.config.minutes, 90); assert.equal(u.json.version, 2);
    const mine = await call(env, k.u, 'GET', `${W}/my-rules`); assert.equal(mine.json.rules.length, 1); assert.equal(mine.json.rules[0].config.minutes, 90);
    assert.equal((await call(env, k.u, 'DELETE', `${W}/rules/${c.json.id}`)).status, 200);
    assert.equal((await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules.length, 0);
  });
  it('a parent sets a rule for a child and it is active AT ONCE: delivered to the child computer without any answer', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    const p = await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, { kind: 'limit', config: { scope: 'total', minutes: 120, enforce: true } }); assert.equal(p.status, 201, p.text);
    assert.equal(p.json.status, 'active'); assert.equal(p.json.origin, 'parent'); assert.equal(p.json.setByMe, true); assert.equal(p.json.locked, false);
    const mine = await call(env, k.u, 'GET', `${W}/my-rules`); assert.equal(mine.json.rules.length, 1);
    assert.deepEqual([mine.json.rules[0].origin, mine.json.rules[0].config.enforce, mine.json.rules[0].config.minutes], ['parent', true, 120]);
    const kv = await call(env, k.u, 'GET', `${W}/rules`); assert.equal(kv.json.rules[0].locked, true); assert.equal(kv.json.rules[0].awaitingMyAnswer, undefined); assert.equal(kv.json.rules[0].pendingChange, undefined);
  });
  it('the child cannot answer, decline, change, switch off or delete a parent rule; nothing changes', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    const p = await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT); const id = p.json.id;
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules/${id}/answer`, { accept: false })), 'rule_set_by_parent');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules/${id}/answer`, { accept: true })), 'nothing_to_answer');
    assert.equal(errCode(await call(env, k.u, 'PUT', `${W}/rules/${id}`, { config: { scope: 'total', minutes: 600 } })), 'rule_set_by_parent');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules/${id}/enabled`, { enabled: false })), 'rule_set_by_parent');
    assert.equal(errCode(await call(env, k.u, 'DELETE', `${W}/rules/${id}`)), 'rule_set_by_parent');
    const mine = (await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules; assert.equal(mine.length, 1); assert.equal(mine[0].config.minutes, 120); assert.equal(mine[0].config.enabled, true);
    const o = await family(env, { teens: true }); assert.equal(errCode(await call(env, o.owner, 'POST', `${W}/rules/${id}/answer`, { accept: true })), 'rule_not_found');       // a stranger gets nothing
  });
  it('the parent activates, deactivates, modifies and removes their rule at will; every change reaches the child computer with a new revision', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    const id = (await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT)).json.id;
    const rev = async () => (await call(env, k.u, 'GET', `${W}/my-rules`)).json; const r0 = await rev();
    const off = await call(env, f.owner, 'POST', `${W}/rules/${id}/enabled`, { enabled: false }); assert.equal(off.status, 200, off.text); assert.equal(off.json.config.enabled, false);
    const r1 = await rev(); assert.notEqual(r1.revision, r0.revision); assert.equal(r1.rules[0].config.enabled, false);                                              // delivered as OFF, not deleted
    const on = await call(env, f.owner, 'POST', `${W}/rules/${id}/enabled`, { enabled: true }); assert.equal(on.json.config.enabled, true);
    const ch = await call(env, f.owner, 'PUT', `${W}/rules/${id}`, { config: { scope: 'total', minutes: 45, enforce: true } }); assert.equal(ch.status, 200, ch.text);
    assert.equal(ch.json.config.minutes, 45); assert.equal(ch.json.version, 4); assert.equal((await rev()).rules[0].config.minutes, 45);
    const sch = await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, { kind: 'schedule', config: { name: 'Bedtime', days: [0, 1, 2], start: '21:00', end: '07:00', enforce: true } }); assert.equal(sch.status, 201, sch.text);
    assert.equal((await rev()).rules.length, 2);
    assert.equal((await call(env, f.owner, 'DELETE', `${W}/rules/${id}`)).status, 200); assert.equal((await rev()).rules.length, 1);
    const ev = (await env.pool.query(`SELECT action FROM family_audit_log WHERE family_id = $1 AND action LIKE 'wellbeing.%' ORDER BY created_at`, [f.familyId])).rows.map((x: any) => x.action);
    for (const t of ['wellbeing.rule_set', 'wellbeing.rule_switched_off', 'wellbeing.rule_switched_on', 'wellbeing.rule_changed', 'wellbeing.rule_removed']) assert.ok(ev.includes(t), t);
  });
  it('any parent with wellbeing.manage can manage the rule; one without it, and a child, cannot', async () => {
    const f = await family(env, { parents: 1, children: 1, teens: true }); const k = f.kids[0]!; const p = f.pars[0]!;
    const id = (await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT)).json.id;
    assert.equal((await call(env, p.u, 'POST', `${W}/rules/${id}/enabled`, { enabled: false })).status, 200);
    assert.equal((await call(env, f.owner, 'PUT', `/members/${p.memberId}/permissions`, { deny: ['wellbeing.manage'] })).status, 200);
    assert.equal(errCode(await call(env, p.u, 'POST', `${W}/rules/${id}/enabled`, { enabled: true })), 'permission_denied');
    assert.equal(errCode(await call(env, p.u, 'DELETE', `${W}/rules/${id}`)), 'permission_denied');
  });
  it('a child cannot set rules for anyone; parental rules cannot be imposed on the owner, another parent or an adult account', async () => {
    const f = await family(env, { parents: 1, children: 1, teens: true }); const k = f.kids[0]!; const p = f.pars[0]!;
    assert.equal(errCode(await call(env, k.u, 'POST', `/members/${f.ownerMemberId}${W}/rules`, LIMIT)), 'permission_denied');
    assert.equal(errCode(await call(env, p.u, 'POST', `/members/${f.ownerMemberId}${W}/rules`, LIMIT)), 'owner_protected');
    assert.equal(errCode(await call(env, p.u, 'POST', `/members/${p.memberId}${W}/rules`, { ...LIMIT })), undefined);      // own rules are always allowed
    assert.equal(errCode(await call(env, f.owner, 'POST', `/members/${p.memberId}${W}/rules`, LIMIT)), 'rule_target_is_parent');
    assert.equal(errCode(await call(env, k.u, 'POST', `/members/${p.memberId}${W}/rules`, LIMIT)), 'permission_denied');
    const a = await family(env);                                                                                          // the "child" here is an adult account (born 1990)
    assert.equal(errCode(await call(env, a.owner, 'POST', `/members/${a.kids[0]!.memberId}${W}/rules`, LIMIT)), 'rule_target_is_adult');
  });
  it('an older account without a date of birth can be a rule target (nothing locks existing families out)', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    await env.pool.query('UPDATE users SET date_of_birth = NULL, dob_required = false WHERE petali_id = $1', [k.u.petaliId]);
    assert.equal((await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT)).status, 201);
  });
  it('a child cannot be granted wellbeing.manage (non-delegable)', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    await call(env, f.owner, 'PUT', `/members/${k.memberId}/permissions`, { grant: ['wellbeing.manage'] });
    assert.equal(errCode(await call(env, k.u, 'POST', `/members/${f.ownerMemberId}${W}/rules`, LIMIT)), 'permission_denied');
  });
  it('privacy of rule lists: personal rules of a member are hidden from parents unless screen time is shared; parent-set rules are always visible to managers', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    await call(env, k.u, 'POST', `${W}/rules`, { kind: 'limit', config: { scope: 'category', category: 'Games', minutes: 15 } });
    const prop = await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT);
    const before = await call(env, f.owner, 'GET', `/members/${k.memberId}${W}/rules`); assert.deepEqual(before.json.rules.map((r: any) => r.id), [prop.json.id]);
    await shareWith(env, k.u, { screenTime: true });
    assert.equal((await call(env, f.owner, 'GET', `/members/${k.memberId}${W}/rules`)).json.rules.length, 2);
    assert.equal(errCode(await call(env, k.u, 'GET', `/members/${f.ownerMemberId}${W}/rules`)), 'permission_denied');
  });
  it('a parent removes and changes the rules a parent set, never the member\u2019s personal rules; the member keeps full control of their own', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    const own = await call(env, k.u, 'POST', `${W}/rules`, LIMIT);
    assert.equal(errCode(await call(env, f.owner, 'DELETE', `${W}/rules/${own.json.id}`)), 'rule_is_personal');
    assert.equal(errCode(await call(env, f.owner, 'POST', `${W}/rules/${own.json.id}/enabled`, { enabled: false })), 'rule_is_personal');
    assert.equal((await call(env, k.u, 'POST', `${W}/rules/${own.json.id}/enabled`, { enabled: false })).status, 200);
  });
  it('rows written before this change (a pending proposal, or a change waiting for an answer) are delivered as the parent intended, with no migration', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    const ins = await env.pool.query(`INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config, status, proposed_by) VALUES ($1,$2,'limit','{"enabled":true,"scope":"total","minutes":50,"warnAtPercent":80,"deviceIds":[]}'::jsonb,'pending',(SELECT user_id FROM family_members WHERE id = $3)) RETURNING id`, [f.familyId, k.memberId, f.ownerMemberId]);
    const mine = (await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules; assert.equal(mine.length, 1); assert.equal(mine[0].origin, 'parent'); assert.equal(mine[0].config.minutes, 50);
    await env.pool.query(`UPDATE family_wellbeing_rules SET status = 'active', pending_config = '{"enabled":true,"scope":"total","minutes":20,"warnAtPercent":80,"deviceIds":[]}'::jsonb, pending_by = (SELECT user_id FROM family_members WHERE id = $2) WHERE id = $1`, [ins.rows[0].id, f.ownerMemberId]);
    assert.equal((await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules[0].config.minutes, 20);
    const rewritten = await call(env, f.owner, 'POST', `${W}/rules/${ins.rows[0].id}/enabled`, { enabled: true }); assert.equal(rewritten.json.status, 'active'); assert.equal(rewritten.json.config.minutes, 20);
  });
  it('validation: bad kind/config, foreign computers, caps and the single break rule', async () => {
    const f = await family(env); const k = f.kids[0]!; const o = await device(env, f.owner, 'Owner2');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules`, { kind: 'nope', config: {} })), 'invalid_rule_kind');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules`, { kind: 'limit', config: { scope: 'total', minutes: 0 } })), 'invalid_rule');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules`, { kind: 'limit', config: { scope: 'total', minutes: 5, deviceIds: [o.id] } })), 'invalid_rule');
    assert.equal((await call(env, k.u, 'POST', `${W}/rules`, { kind: 'limit', config: { scope: 'total', minutes: 5, deviceIds: [k.dev] } })).status, 201);
    assert.equal((await call(env, k.u, 'POST', `${W}/rules`, { kind: 'break', config: {} })).status, 201);
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules`, { kind: 'break', config: { intervalMinutes: 30 } })), 'break_rule_exists');
    assert.equal((await call(env, k.u, 'POST', `${W}/rules`, { extra: 1, kind: 'break', config: {} })).status, 400);
    for (let i = 0; i < 29; i += 1) assert.equal((await call(env, k.u, 'POST', `${W}/rules`, { kind: 'limit', config: { scope: 'app', app: `a${i}.exe`, minutes: 5 } })).status, 201);
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules`, LIMIT)), 'too_many_rules');
  });
  it('rules disappear with membership; leaving removes them; unauthenticated and no-family answers', async () => {
    const f = await family(env); const k = f.kids[0]!;
    await call(env, k.u, 'POST', `${W}/rules`, LIMIT);
    assert.equal((await env.call('GET', `/v1/family${W}/my-rules`)).status, 401);
    await call(env, f.owner, 'DELETE', `/members/${k.memberId}`);
    const mine = await call(env, k.u, 'GET', `${W}/my-rules`); assert.equal(mine.json.inFamily, false); assert.deepEqual(mine.json.rules, []);
    assert.equal((await env.pool.query('SELECT count(*)::int n FROM family_wellbeing_rules WHERE member_id = $1', [k.memberId])).rows[0].n, 0);
    assert.equal(errCode(await call(env, k.u, 'GET', `${W}/rules`)), 'family_not_found');
  });
  it('the database refuses a rule for a member of another family', async () => {
    const a = await family(env); const b = await family(env);
    await assert.rejects(env.pool.query(`INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config) VALUES ($1,$2,'limit','{}')`, [a.familyId, b.kids[0]!.memberId]));
  });
  it('my-rules returns a stable revision that changes with the rules', async () => {
    const f = await family(env); const k = f.kids[0]!;
    const r0 = (await call(env, k.u, 'GET', `${W}/my-rules`)).json.revision; const c = await call(env, k.u, 'POST', `${W}/rules`, LIMIT);
    const r1 = (await call(env, k.u, 'GET', `${W}/my-rules`)).json.revision; assert.notEqual(r0, r1);
    assert.equal((await call(env, k.u, 'GET', `${W}/my-rules`)).json.revision, r1);
    await call(env, k.u, 'PUT', `${W}/rules/${c.json.id}`, { config: { scope: 'total', minutes: 5 } }); assert.notEqual((await call(env, k.u, 'GET', `${W}/my-rules`)).json.revision, r1);
  });
});

describe('wellbeing report: consent, device scoping, calculation', () => {
  useEnv();
  const seed = async (f: Fam) => { const k = f.kids[0]!;
    await putDoc(env, k.u.id, k.dev, 'wellbeing', dayAgo(env, 0), wdoc(dayAgo(env, 0), [{ exceeded: true }, { exceeded: false }], { reminders: 3, dismissed: 1, taken: 2 }, 600_000));
    await putDoc(env, k.u.id, k.dev, 'wellbeing', dayAgo(env, 1), wdoc(dayAgo(env, 1), [{ exceeded: false }]));
    await putDoc(env, k.u.id, k.dev, 'wellbeing', dayAgo(env, 8), wdoc(dayAgo(env, 8), [{ exceeded: true }, { exceeded: true }])); };
  const rep = (f: Fam, who: { token: string }, extra = {}) => call(env, who, 'GET', `/members/${f.kids[0]!.memberId}${W}/report${q({ from: dayAgo(env, 6), to: dayAgo(env, 0), today: dayAgo(env, 0), ...extra })}`);

  it('is restricted for a parent until the child shares both individual reports and screen time', async () => {
    const f = await family(env); await seed(f);
    assert.equal((await rep(f, f.owner)).json.reason, 'not_shared');
    await shareWith(env, f.kids[0]!.u, { individualReports: true }); assert.equal((await rep(f, f.owner)).json.state, 'restricted');
    await shareWith(env, f.kids[0]!.u, { screenTime: true }); assert.equal((await rep(f, f.owner)).json.state, 'ok');
    const body = JSON.stringify((await call(env, f.owner, 'GET', `/members/${f.kids[0]!.memberId}${W}/report${q({ from: dayAgo(env, 6), to: dayAgo(env, 0), today: dayAgo(env, 0) })}`)).json);
    assert.ok(!body.includes(f.kids[0]!.u.id) && !body.includes(f.kids[0]!.u.email));
    await shareWith(env, f.kids[0]!.u, { individualReports: false }); assert.equal((await rep(f, f.owner)).json.state, 'restricted');
  });
  it('the member always sees their own report with measured, calculated and comparison blocks; device list is theirs', async () => {
    const f = await family(env); await seed(f); const k = f.kids[0]!;
    const r = await rep(f, k.u); assert.equal(r.status, 200, r.text); assert.equal(r.json.state, 'ok');
    assert.equal(r.json.measured.daysWithData, 2); assert.equal(r.json.measured.daysInRange, 7); assert.equal(r.json.measured.days.filter((d: any) => d.limits === null).length, 5);
    assert.deepEqual({ ...r.json.calculated }, { daysWithData: 2, limitsEvaluated: 3, limitsExceeded: 1, limitsWithinLimit: 2, complianceRate: 66.7, daysWithAnExceededLimit: 1, breakReminders: 3, breaksDismissed: 1, breaksTaken: 2, scheduleViolationMs: 600000 });
    assert.equal(r.json.comparison.state, 'ok'); assert.equal(r.json.comparison.previous.limitsEvaluated, 2); assert.equal(r.json.comparison.complianceRateChange, 66.7);
    assert.equal(r.json.devices[0].deviceId, k.dev);
  });
  it('a day without a document is "no data", never "within the limit"; no data at all is an empty state; comparison says why it cannot be made', async () => {
    const f = await family(env); const k = f.kids[0]!;
    assert.equal((await rep(f, k.u)).json.reason, 'no_data');
    await putDoc(env, k.u.id, k.dev, 'wellbeing', dayAgo(env, 0), wdoc(dayAgo(env, 0), [{ exceeded: false }]));
    const r = await rep(f, k.u); assert.equal(r.json.comparison.state, 'unavailable'); assert.equal(r.json.comparison.reason, 'no_previous_data'); assert.equal(r.json.calculated.complianceRate, 100);
  });
  it('a parent sees only computers the child linked to the family and device names only with deviceInfo', async () => {
    const f = await family(env); const k = f.kids[0]!; const hidden = await device(env, k.u, 'Hidden PC');
    await putDoc(env, k.u.id, hidden.id, 'wellbeing', dayAgo(env, 0), wdoc(dayAgo(env, 0), [{ exceeded: true }, { exceeded: true }]));
    await putDoc(env, k.u.id, k.dev, 'wellbeing', dayAgo(env, 0), wdoc(dayAgo(env, 0), [{ exceeded: false }]));
    await shareWith(env, k.u, { screenTime: true, individualReports: true });
    const p = await rep(f, f.owner); assert.equal(p.json.calculated.limitsEvaluated, 1); assert.equal(p.json.devices, null);
    const me = await rep(f, k.u); assert.equal(me.json.calculated.limitsEvaluated, 3);
    await shareWith(env, k.u, { deviceInfo: true }); assert.equal((await rep(f, f.owner)).json.devices.length, 1);
  });
  it('sibling and foreign ids behave like unknown; invalid ranges are rejected', async () => {
    const f = await family(env, { children: 2 }); const o = await family(env);
    assert.equal((await call(env, f.kids[1]!.u, 'GET', `/members/${f.kids[0]!.memberId}${W}/report`)).json.reason, 'no_permission');
    assert.equal(errCode(await call(env, f.owner, 'GET', `/members/${o.kids[0]!.memberId}${W}/report`)), 'member_not_found');
    const k = f.kids[0]!; assert.equal(errCode(await call(env, k.u, 'GET', `/members/${k.memberId}${W}/report${q({ from: '2999-01-01', to: '2999-01-02' })}`)), 'range_in_future');
    assert.equal(errCode(await call(env, k.u, 'GET', `/members/${k.memberId}${W}/report${q({ from: 'x' })}`)), 'invalid_range');
  });
});

describe('wellbeing sync document kind', () => {
  useEnv();
  it('a computer can upload its wellbeing day; invalid documents are rejected', async () => {
    const k = KINDS['wellbeing']!; const day = dayAgo(env, 0);
    assert.equal(k.validate(wdoc(day, [{ exceeded: true }]), day), null);
    assert.ok(k.validate({ ...wdoc(day, []), dayKey: 'x' }, day)); assert.ok(k.validate({ dayKey: day, activeMs: 1, limits: 'x', schedules: [], breaks: {} }, day)); assert.ok(k.validate(null, day));
    assert.equal(k.scope, 'device'); assert.equal(k.allowDelete, false);
  });
  it('migration 0006 is additive: schema version 6 and the earlier tables are intact', async () => {
    assert.equal((await env.pool.query('SELECT max(version)::int v FROM schema_migrations')).rows[0].v, 12);   // 0006 is additive; 11 = 0011_security_email_neurons on top
    for (const t of ['families', 'family_members', 'sync_documents', 'devices']) assert.equal((await env.pool.query('SELECT to_regclass($1) r', [t])).rows[0].r, t);
  });
});

describe('parent account deleted or removed', () => {
  useEnv();
  it('rules a deleted co-parent set stay in force and stay locked for the child (they pass to the owner), and the owner can still manage them', async () => {
    const f = await family(env, { parents: 1, children: 1, teens: true }); const k = f.kids[0]!; const p = f.pars[0]!;
    const id = (await call(env, p.u, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT)).json.id;
    const del = await env.call('POST', '/v1/account/delete', { token: p.u.token, body: { password: p.u.password, confirmPetaliId: p.u.petaliId } }); assert.equal(del.status, 200, del.text);
    const mine = (await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules; assert.equal(mine.length, 1); assert.equal(mine[0].origin, 'parent');
    assert.equal(errCode(await call(env, k.u, 'POST', `${W}/rules/${id}/enabled`, { enabled: false })), 'rule_set_by_parent');
    assert.equal((await call(env, f.owner, 'POST', `${W}/rules/${id}/enabled`, { enabled: false })).status, 200);
  });
  it('removing the child from the family ends the rules (nothing of the family stays on the child account)', async () => {
    const f = await family(env, { teens: true }); const k = f.kids[0]!;
    await call(env, f.owner, 'POST', `/members/${k.memberId}${W}/rules`, LIMIT);
    await call(env, f.owner, 'DELETE', `/members/${k.memberId}`);
    assert.deepEqual((await call(env, k.u, 'GET', `${W}/my-rules`)).json.rules, []);
  });
});
