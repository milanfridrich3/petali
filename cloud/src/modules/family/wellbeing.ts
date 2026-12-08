import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/pool';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import type { ConsentService } from '../consent/service';
import { isAdministratorRole } from './permissions';
import { audit, loadMember, loadMembership, loadSharing, requireMembership, type Client, type Db, type Membership } from './access';
import { dayKeys, resolveWindow } from './dashboard-core';
import { canManageMember, canViewMemberData, type Sharing } from './permissions';
import { LIMITS, dayCompliance, isRuleKind, validateConfig, type RuleConfig, type RuleKind } from './wellbeing-core';

// Digital Wellbeing, Stage 3: rules (limits, schedules, break reminders) of family members, proposals between members, delivery of a member's own active
// rules to their computers, and the compliance report built from what the computers synchronised.
//
// Principles (Petali 1.7.0 Phase 2, parental control):
//   * A member creates, changes, switches off and removes their OWN rules directly (origin 'self').
//   * A PARENT (permission wellbeing.manage, never for the owner-less cases canManageMember refuses) sets rules for a CHILD-role member who is not an adult account.
//     Such a rule (origin 'parent') is active at once: the child does not accept it, cannot decline, change, switch off or remove it. Only the parent side (any member
//     with wellbeing.manage over that child) can change, switch it on or off, or delete it. Rules cannot be imposed on a parent / administrator or on an adult account:
//     they can only make rules for themselves.
//   * Parental CONSENT for the child's Petali ID account (src/modules/consent) is a different mechanism and is untouched by this.
//   * Rules are only DELIVERED (myRules) from the signed-in account's own rows. Nobody can read a member's usage through this module.
//   * LEGACY rows from before this change ('pending' proposals, or an active rule with a change waiting for an answer) are read as what the parent intended: active, with the
//     waiting change applied. The row is rewritten the next time anybody touches it. No data migration is needed and none is run.
//   * The compliance report needs the member's consent (individualReports AND screenTime) exactly like the Stage 2 reports; the member always sees their own.
//   * Everything is decided from fresh rows inside the request; ids are looked up inside the caller's own family (a foreign id is "not found").
type RuleRow = {
  id: string; family_id: string; member_id: string; kind: string; config: unknown; status: string; proposed_by: string | null;
  pending_config: unknown; pending_by: string | null; version: number; created_at: Date; updated_at: Date;
};
const COLS = 'id, family_id, member_id, kind, config, status, proposed_by, pending_config, pending_by, version, created_at, updated_at';

export function createWellbeingService(deps: { pool: Pool; consent: ConsentService; now?: () => number }) {
  const { pool } = deps;
  const consentSvc = deps.consent;
  const now = deps.now ?? Date.now;
  const lock = (tx: PoolClient, key: string) => tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);

  async function withFamilyTx<T>(userId: string, fn: (tx: PoolClient, m: Membership) => Promise<T>): Promise<T> {
    return withTransaction(pool, async (tx) => {
      const first = (await tx.query<{ family_id: string }>('SELECT family_id FROM family_members WHERE user_id = $1', [userId])).rows[0];
      if (!first) throw notFound('family_not_found', 'You are not in a family.');
      await lock(tx, `family:${first.family_id}`);
      const m = await loadMembership(tx, userId);
      if (!m || m.familyId !== first.family_id) throw notFound('family_not_found', 'You are not in a family.');
      return fn(tx, m);
    });
  }

  // Legacy rows read as the parent intended: a 'pending' proposal is active, and a change waiting for an answer is the current config.
  const eff = (r: RuleRow): RuleRow => (r.status === 'pending' || (r.pending_config !== null && r.pending_by !== null)
    ? { ...r, status: 'active', config: r.pending_config !== null && r.pending_by !== null ? r.pending_config : r.config, pending_config: null, pending_by: null } : r);
  const isLegacy = (r: RuleRow) => r.status === 'pending' || r.pending_config !== null;

  const ruleDto = (raw: RuleRow, viewerUserId: string, subjectUserId: string) => {
    const r = eff(raw); const byParent = r.proposed_by !== null;
    return {
      id: r.id, memberId: r.member_id, kind: r.kind, config: r.config, status: 'active', version: r.version,
      origin: byParent ? 'parent' : 'self', setByMe: r.proposed_by === viewerUserId,
      // true for the child the rule is for: it can read the rule but not change it
      locked: byParent && subjectUserId === viewerUserId,
      createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
    };
  };

  // Only a child-role member who is not an adult account can be given parental rules; a parent can only make rules for themselves.
  async function assertParentalTarget(tx: Db, target: { member_id: string; role: string; user_id: string }) {
    if (isAdministratorRole(target.role)) throw forbidden('rule_target_is_parent', 'Parental rules can only be set for a child. A parent can only make rules for themselves.');
    if ((await consentSvc.classifyIn(tx as PoolClient, target.user_id)).ageBand === 'adult') throw forbidden('rule_target_is_adult', 'Parental rules cannot be set for an adult account.');
  }

  function parse(kind: unknown, raw: unknown): { kind: RuleKind; config: RuleConfig } {
    if (!isRuleKind(kind)) throw badRequest('invalid_rule_kind', 'kind must be limit, schedule or break.');
    const v = validateConfig(kind, raw);
    if (!v.ok) throw badRequest('invalid_rule', v.error);
    return { kind, config: v.config };
  }

  // The devices a rule may name must be computers of the SUBJECT (a rule cannot point at somebody else's computer).
  async function checkDevices(db: Db, subjectUserId: string, config: RuleConfig): Promise<void> {
    const ids = (config as { deviceIds?: string[] }).deviceIds ?? [];
    if (!ids.length) return;
    const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM devices WHERE user_id = $1 AND revoked_at IS NULL AND id = ANY($2::uuid[])', [subjectUserId, ids]);
    if ((r.rows[0]?.n ?? 0) !== ids.length) throw badRequest('invalid_rule', 'A rule can only name computers of the member it is for.');
  }

  async function loadRule(db: Db, familyId: string, ruleId: string, forUpdate = false): Promise<{ rule: RuleRow; subjectUserId: string }> {
    const r = await db.query<RuleRow & { subject_user: string }>(
      `SELECT ${COLS.split(', ').map((c) => `w.${c}`).join(', ')}, m.user_id AS subject_user FROM family_wellbeing_rules w JOIN family_members m ON m.id = w.member_id
       WHERE w.id = $1 AND w.family_id = $2 ${forUpdate ? 'FOR UPDATE OF w' : ''}`, [ruleId, familyId]);
    const row = r.rows[0]; if (!row) throw notFound('rule_not_found', 'Rule not found.');
    return { rule: row, subjectUserId: row.subject_user };
  }

  async function countRules(db: Db, memberId: string, kind: RuleKind): Promise<number> {
    return (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM family_wellbeing_rules WHERE member_id = $1 AND kind = $2', [memberId, kind])).rows[0]?.n ?? 0;
  }

  // ---- reading rules -----------------------------------------------------------------------------------------------------------------------
  // Own rules: everything (including proposals waiting for the answer). Another member's rules need wellbeing.manage and show only what a family
  // manager set or proposed; a member's purely personal rules stay private unless the member shares screen time.
  async function list(userId: string, memberId?: string) {
    const viewer = await requireMembership(pool, userId);
    const target = await loadMember(pool, viewer.familyId, memberId ?? viewer.memberId);
    const self = target.member_id === viewer.memberId;
    if (!self && !viewer.permissions.has('wellbeing.manage')) throw forbidden('permission_denied', 'You do not have permission to do this.');
    const rows = (await pool.query<RuleRow>(`SELECT ${COLS} FROM family_wellbeing_rules WHERE member_id = $1 ORDER BY kind, created_at, id`, [target.member_id])).rows;
    let visible = rows;
    if (!self) {
      const sh = (await loadSharing(pool, [target.member_id])).get(target.member_id) as Sharing;
      const sees = canViewMemberData(viewer, { memberId: target.member_id, familyId: target.family_id, sharing: sh }, 'screenTime').allowed;
      visible = rows.filter((r) => sees || r.proposed_by !== null);
    }
    return { member: { memberId: target.member_id, petaliId: target.petali_id, displayName: target.display_name, isSelf: self }, rules: visible.map((r) => ruleDto(r, userId, target.user_id)), limits: { maxLimitRules: LIMITS.maxLimitRules, maxScheduleRules: LIMITS.maxScheduleRules } };
  }

  // What the signed-in account's computers must evaluate. Only active rules of the caller, never proposals, never somebody else's rules.
  async function myRules(userId: string) {
    const m = await loadMembership(pool, userId);
    const serverTime = new Date(now()).toISOString();
    if (!m) return { inFamily: false, revision: 'none', serverTime, rules: [] as unknown[] };
    const rows = (await pool.query<RuleRow>(`SELECT ${COLS} FROM family_wellbeing_rules WHERE member_id = $1 ORDER BY kind, created_at, id`, [m.memberId])).rows.map(eff);
    const revision = createHash('sha256').update(rows.map((r) => `${r.id}:${r.version}:${JSON.stringify(r.config).length}:${r.proposed_by === null ? 's' : 'p'}`).join('|')).digest('hex').slice(0, 16);
    // origin tells the computer who set the rule, so the child gets a clear notice for a parent's rule and none for their own
    return { inFamily: true, revision, serverTime, rules: rows.map((r) => ({ id: r.id, kind: r.kind, version: r.version, origin: r.proposed_by === null ? 'self' : 'parent', config: r.config })) };
  }

  // ---- changing rules -----------------------------------------------------------------------------------------------------------------------
  async function create(userId: string, memberId: string | null, body: { kind: unknown; config: unknown }, client: Client) {
    const { kind, config } = parse(body.kind, body.config);
    return withFamilyTx(userId, async (tx, viewer) => {
      const target = await loadMember(tx, viewer.familyId, memberId ?? viewer.memberId);
      const self = target.member_id === viewer.memberId;
      if (!self) {
        if (!viewer.permissions.has('wellbeing.manage')) throw forbidden('permission_denied', 'You do not have permission to do this.');
        const ok = canManageMember(viewer, { memberId: target.member_id, role: target.role, isOwner: target.is_owner });
        if (!ok.ok) throw forbidden(ok.code, ok.message);
        await assertParentalTarget(tx, target);
      }
      await checkDevices(tx, target.user_id, config);
      const cap = kind === 'limit' ? LIMITS.maxLimitRules : kind === 'schedule' ? LIMITS.maxScheduleRules : 2;
      if ((await countRules(tx, target.member_id, kind)) >= cap) throw conflict('too_many_rules', 'There are already too many rules of this kind.');
      if (kind === 'break' && (await countRules(tx, target.member_id, 'break')) > 0) throw conflict('break_rule_exists', 'Break reminders already exist for this member; change them instead.');
      const r = await tx.query<RuleRow>(
        `INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config, status, proposed_by) VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING ${COLS}`,
        [viewer.familyId, target.member_id, kind, JSON.stringify(config), 'active', self ? null : userId]);
      const row = r.rows[0] as RuleRow;
      await audit(tx, viewer.familyId, self ? 'wellbeing.rule_created' : 'wellbeing.rule_set', userId, target.user_id, { ruleId: row.id, kind }, client, self ? 'actor' : 'family');
      return ruleDto(row, userId, target.user_id);
    });
  }

  // Who may change a rule: the member for their OWN rules; a parent-side member (wellbeing.manage over a child) for rules a parent set. Never the child for a parent's rule.
  async function authorise(tx: PoolClient, viewer: Membership, userId: string, rule: RuleRow, subjectUserId: string) {
    if (subjectUserId === userId) {
      if (rule.proposed_by !== null) throw forbidden('rule_set_by_parent', 'This rule was set by a parent. You can see it, but only a parent can change, switch off or remove it.');
      return;
    }
    if (!viewer.permissions.has('wellbeing.manage')) throw forbidden('permission_denied', 'You do not have permission to do this.');
    const target = await loadMember(tx, viewer.familyId, rule.member_id);
    const ok = canManageMember(viewer, { memberId: target.member_id, role: target.role, isOwner: target.is_owner });
    if (!ok.ok) throw forbidden(ok.code, ok.message);
    if (rule.proposed_by === null) throw forbidden('rule_is_personal', 'This is the member\u2019s own rule; only the member can change it. Make a rule of your own instead.');
    await assertParentalTarget(tx, target);
  }

  async function writeConfig(tx: PoolClient, rule: RuleRow, config: unknown): Promise<RuleRow> {
    return (await tx.query<RuleRow>(`UPDATE family_wellbeing_rules SET config = $2::jsonb, status = 'active', pending_config = NULL, pending_by = NULL, version = version + 1 WHERE id = $1 RETURNING ${COLS}`, [rule.id, JSON.stringify(config)])).rows[0] as RuleRow;
  }

  async function update(userId: string, ruleId: string, rawConfig: unknown, client: Client) {
    return withFamilyTx(userId, async (tx, viewer) => {
      const { rule: raw, subjectUserId } = await loadRule(tx, viewer.familyId, ruleId, true);
      const rule = eff(raw); const kind = rule.kind as RuleKind;
      const parsed = parse(kind, rawConfig);
      await authorise(tx, viewer, userId, rule, subjectUserId);
      await checkDevices(tx, subjectUserId, parsed.config);
      const row = await writeConfig(tx, rule, parsed.config);
      const self = subjectUserId === userId;
      await audit(tx, viewer.familyId, self ? 'wellbeing.rule_updated' : 'wellbeing.rule_changed', userId, subjectUserId, { ruleId, kind }, client, self ? 'actor' : 'family');
      return ruleDto(row, userId, subjectUserId);
    });
  }

  // Switch a rule on or off without touching anything else. A parent does this for their own rules for a child; a member does it for their own rules.
  async function setEnabled(userId: string, ruleId: string, enabled: boolean, client: Client) {
    return withFamilyTx(userId, async (tx, viewer) => {
      const { rule: raw, subjectUserId } = await loadRule(tx, viewer.familyId, ruleId, true);
      const rule = eff(raw);
      await authorise(tx, viewer, userId, rule, subjectUserId);
      const cfg = { ...(rule.config as Record<string, unknown>), enabled };
      const row = await writeConfig(tx, rule, cfg);
      const self = subjectUserId === userId;
      await audit(tx, viewer.familyId, enabled ? 'wellbeing.rule_switched_on' : 'wellbeing.rule_switched_off', userId, subjectUserId, { ruleId, kind: rule.kind }, client, self ? 'actor' : 'family');
      return ruleDto(row, userId, subjectUserId);
    });
  }

  // Kept so that a computer running an older Petali does not break: there is nothing to answer any more. A parent's rule is never up to the child.
  async function respond(userId: string, ruleId: string, accept: boolean, client: Client) {
    void client;
    return withFamilyTx(userId, async (tx, viewer) => {
      const { rule, subjectUserId } = await loadRule(tx, viewer.familyId, ruleId, true);
      if (subjectUserId !== userId) throw forbidden('permission_denied', 'Only the member a rule is for can answer it, and parental rules need no answer.');
      if (!accept && rule.proposed_by !== null) throw forbidden('rule_set_by_parent', 'This rule was set by a parent and cannot be declined.');
      throw conflict('nothing_to_answer', 'Rules set by a parent apply without your answer.');
    });
  }

  // The member removes their own rules. A parent removes the rules a parent set for a child (never the child's personal rules). The child cannot remove a parent's rule.
  async function remove(userId: string, ruleId: string, client: Client) {
    return withFamilyTx(userId, async (tx, viewer) => {
      const { rule: raw, subjectUserId } = await loadRule(tx, viewer.familyId, ruleId, true);
      const rule = eff(raw);
      await authorise(tx, viewer, userId, rule, subjectUserId);
      await tx.query('DELETE FROM family_wellbeing_rules WHERE id = $1', [ruleId]);
      await audit(tx, viewer.familyId, 'wellbeing.rule_removed', userId, subjectUserId, { ruleId, kind: rule.kind }, client, subjectUserId === userId ? 'actor' : 'family');
      return { id: ruleId, removed: true as const };
    });
  }

  // ---- report ---------------------------------------------------------------------------------------------------------------------------------
  // Compliance and break statistics from the "wellbeing" documents the member's computers synchronised. Measured (what the computers recorded) is kept apart
  // from configured (the rules as they are now) and calculated (the summary). A day without a document is "no data", never "within the limit".
  async function report(userId: string, memberId: string, q: Record<string, unknown>) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const viewer = await requireMembership(c, userId);
      const target = await loadMember(c, viewer.familyId, memberId);
      const self = target.member_id === viewer.memberId;
      const sh = (await loadSharing(c, [target.member_id])).get(target.member_id) as Sharing;
      const dec = (cat: 'individualReports' | 'screenTime' | 'deviceInfo') => canViewMemberData(viewer, { memberId: target.member_id, familyId: target.family_id, sharing: sh }, cat);
      const reports = dec('individualReports'); const screen = dec('screenTime');
      const base = { member: { memberId: target.member_id, petaliId: target.petali_id, displayName: target.display_name, isSelf: self } };
      if (!reports.allowed || !screen.allowed) { await c.query('COMMIT'); return { ...base, state: 'restricted' as const, reason: (!reports.allowed ? reports : screen).reason }; }
      const w = resolveWindow(q, now());
      const dev = (await c.query<{ id: string; name: string | null }>(
        `SELECT d.id, d.name FROM devices d LEFT JOIN family_devices fd ON fd.device_id = d.id AND fd.family_id = $1
         WHERE d.user_id = $2 AND d.revoked_at IS NULL AND ($3::boolean OR fd.member_id = $4) ORDER BY d.created_at, d.id`, [viewer.familyId, target.user_id, self, target.member_id])).rows;
      if (!dev.length) { await c.query('COMMIT'); return { ...base, state: 'empty' as const, reason: self ? 'no_devices' : 'no_devices_shared' }; }
      type DayRow = NonNullable<ReturnType<typeof dayCompliance>>;
      const load = async (from: string, to: string) => {
        const docs = (await c.query<{ device_id: string; doc_key: string; data: unknown }>(
          `SELECT device_id, doc_key, data FROM sync_documents WHERE kind = 'wellbeing' AND NOT deleted AND device_id = ANY($1::uuid[]) AND doc_key >= $2 AND doc_key <= $3`, [dev.map((d) => d.id), from, to])).rows;
        const byDay = new Map<string, unknown[]>(); const byDevice = new Map<string, unknown[]>();
        for (const d of docs) { const a1 = byDay.get(d.doc_key) ?? []; a1.push(d.data); byDay.set(d.doc_key, a1); const a2 = byDevice.get(d.device_id) ?? []; a2.push(d.data); byDevice.set(d.device_id, a2); }
        const keys = dayKeys(from, to);
        const days = keys.map((k) => dayCompliance(k, byDay.get(k) ?? []) ?? { day: k, limits: null, exceeded: null, withinLimit: null, breaks: null, scheduleViolationMs: null });
        const have = days.filter((d): d is DayRow => d.limits !== null);
        const sum = (f: (d: DayRow) => number) => have.reduce((a, d) => a + f(d), 0);
        const evaluated = sum((d) => d.limits); const exceeded = sum((d) => d.exceeded);
        return {
          days, byDevice, keys: keys.length, have: have.length,
          calc: {
            daysWithData: have.length, limitsEvaluated: evaluated, limitsExceeded: exceeded, limitsWithinLimit: evaluated - exceeded,
            complianceRate: evaluated > 0 ? Math.round(((evaluated - exceeded) / evaluated) * 1000) / 10 : null,
            daysWithAnExceededLimit: have.filter((d) => d.exceeded > 0).length,
            breakReminders: sum((d) => d.breaks.reminders), breaksDismissed: sum((d) => d.breaks.dismissed), breaksTaken: sum((d) => d.breaks.taken),
            scheduleViolationMs: sum((d) => d.scheduleViolationMs),
          },
        };
      };
      const cur = await load(w.range.from, w.range.to);
      if (!cur.have) { await c.query('COMMIT'); return { ...base, state: 'empty' as const, reason: 'no_data', range: w.range }; }
      const prev = await load(w.previous.from, w.previous.to);
      const showDevices = self || dec('deviceInfo').allowed;
      const out = {
        ...base, state: 'ok' as const, range: w.range,
        measured: { daysWithData: cur.have, daysInRange: cur.keys, days: cur.days },
        calculated: cur.calc,
        // Compared only when BOTH periods have evaluated limits; otherwise it says why not (never a comparison against nothing).
        comparison: prev.have > 0 && prev.calc.limitsEvaluated > 0 && cur.calc.limitsEvaluated > 0
          ? { state: 'ok' as const, previous: { range: w.previous, ...prev.calc }, complianceRateChange: cur.calc.complianceRate !== null && prev.calc.complianceRate !== null ? Math.round((cur.calc.complianceRate - prev.calc.complianceRate) * 10) / 10 : null }
          : { state: 'unavailable' as const, reason: prev.have === 0 ? 'no_previous_data' : 'no_limits_to_compare', previousRange: w.previous },
        devices: showDevices ? dev.map((d) => { const per = cur.byDevice.get(d.id) ?? []; const dd = per.map((x) => dayCompliance('x', [x])).filter((x): x is DayRow => x !== null);
          return { deviceId: d.id, name: d.name, daysWithData: dd.length, limitsEvaluated: dd.reduce((a, x) => a + x.limits, 0), limitsExceeded: dd.reduce((a, x) => a + x.exceeded, 0) }; }) : null,
      };
      await c.query('COMMIT');
      return out;
    } catch (e) { try { await c.query('ROLLBACK'); } catch { /* keep the original error */ } throw e; } finally { c.release(); }
  }

  async function configured(userId: string, memberId: string) {   // the configured limits shown beside a report (rules, not measurements)
    return list(userId, memberId);
  }

  void isLegacy;
  return { list, myRules, create, update, setEnabled, respond, remove, report, configured };
}
export type WellbeingService = ReturnType<typeof createWellbeingService>;
