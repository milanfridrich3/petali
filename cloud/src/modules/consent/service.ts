import { randomBytes as nodeRandomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { RequestHandler } from 'express';
import type { Config } from '../../config/env';
import { assertPolicy, classify, parseDateOfBirth, type AgePolicy, type Classification } from '../../lib/age-policy';
import { sha256Hex } from '../../lib/crypto';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { withTransaction } from '../../db/pool';

// Parental consent for child accounts (Petali 1.7.0 Phase 2).
//
// WHAT "VERIFIED" MEANS HERE, AND WHAT IT DOES NOT.
//   status 'requested'  an UNVERIFIED request: the child's account asked for approval, nobody has acted. It unlocks nothing.
//   status 'approved'   VERIFIED parental consent in the only sense this software can establish: a signed-in Petali ID account that
//                       (a) gave a date of birth that makes it an adult, (b) has a verified email address, (c) is not the child, and
//                       (d) presented the one-time code that only the child's own session was shown,
//                       approved it. A self-declared tick box can never produce this status.
//   The software cannot prove that the approver IS the child's parent or legal guardian (a date of birth is a self-declaration and no identity
//   document is checked). Whether this method is enough under GDPR Art. 8(2) ("reasonable efforts ... taking into consideration available
//   technology") is a legal decision recorded in legal/OWNER-REVIEW.md, section H. If email delivery is not configured, no account can be
//   email-verified, so no approval can happen and every child account stays restricted: the failure is safe, never open.
const CODE_RE = /^PAR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type ConsentStatus = 'not_required' | 'none' | 'requested' | 'approved' | 'rejected' | 'expired' | 'withdrawn';
type Row = { id: string; child_user_id: string; parent_user_id: string | null; status: string; code_hash: string | null; requested_at: Date; expires_at: Date; decided_at: Date | null; valid_until: Date | null; withdrawn_at: Date | null; withdrawn_reason: string | null };
type Db = Pool | PoolClient;

export function newApprovalCode(randomBytes: (n: number) => Uint8Array = nodeRandomBytes): string {
  const b = randomBytes(8); let s = '';
  for (let i = 0; i < 8; i += 1) s += ALPHABET[(b[i] as number) % 32];
  return `PAR-${s.slice(0, 4)}-${s.slice(4)}`;
}

export function createConsentService(deps: { pool: Pool; config: Config; now?: () => number }) {
  const { pool, config } = deps; const now = deps.now ?? Date.now;
  const policy: AgePolicy = assertPolicy({ consentAge: config.age.consentAge, adultAge: config.age.adultAge });
  const clock = () => new Date(now());

  type UserAge = { id: string; petali_id: string; display_name: string | null; date_of_birth: string | null; dob_required: boolean; email_verified_at: Date | null; deletion_requested_at: Date | null };
  async function loadUser(db: Db, userId: string, lock = false): Promise<UserAge> {
    const r = await db.query<UserAge>(`SELECT id, petali_id, display_name, to_char(date_of_birth, 'YYYY-MM-DD') AS date_of_birth, dob_required, email_verified_at, deletion_requested_at FROM users WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [userId]);
    const u = r.rows[0]; if (!u) throw forbidden('account_missing', 'This account no longer exists.');
    return u;
  }

  // What the record means RIGHT NOW: expiry is evaluated when read, so nothing depends on a background job having run.
  function effective(row: Row | undefined): ConsentStatus {
    if (!row) return 'none';
    const t = now();
    if (row.status === 'requested' && row.expires_at.getTime() <= t) return 'expired';
    if (row.status === 'approved' && row.valid_until && row.valid_until.getTime() <= t) return 'expired';
    return row.status as ConsentStatus;
  }
  async function latest(db: Db, childId: string): Promise<Row | undefined> {
    return (await db.query<Row>('SELECT * FROM parental_consents WHERE child_user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [childId])).rows[0];
  }

  const dto = (u: UserAge) => classify(u.date_of_birth, clock(), policy);

  async function statusFor(userId: string) {
    const u = await loadUser(pool, userId); const c = dto(u);
    const row = c.consentRequired ? await latest(pool, userId) : undefined;
    const st: ConsentStatus = !c.consentRequired ? 'not_required' : effective(row);
    return {
      accountType: c.accountType, ageBand: c.ageBand, consentRequired: c.consentRequired,
      dateOfBirthMissing: u.date_of_birth === null && u.dob_required,
      status: st,
      verified: st === 'approved',                               // the ONLY value that means verified parental consent
      ...(row && c.consentRequired ? { requestedAt: row.requested_at.toISOString(), expiresAt: (st === 'approved' && row.valid_until ? row.valid_until : row.expires_at).toISOString() } : {}),
      restricted: (c.consentRequired && st !== 'approved') || (u.date_of_birth === null && u.dob_required),
    };
  }

  // The child's own session asks for (or renews) an approval code. The plain code is returned once and never stored.
  async function requestApproval(childId: string) {
    return withTransaction(pool, async (tx) => {
      const u = await loadUser(tx, childId, true);
      const c = dto(u);
      if (!c.consentRequired) throw conflict('consent_not_required', 'This account does not need parental consent.');
      const cur = await latest(tx, childId);
      const st = effective(cur);
      if (st === 'approved') throw conflict('consent_already_approved', 'Parental consent is already in place.');
      if (cur && (cur.status === 'requested')) await tx.query(`UPDATE parental_consents SET status = 'expired', code_hash = NULL, decided_at = $2 WHERE id = $1`, [cur.id, clock()]);   // an older open code stops working
      if (cur && cur.status === 'approved' && st === 'expired') await tx.query(`UPDATE parental_consents SET status = 'expired', withdrawn_at = COALESCE(withdrawn_at, $2) WHERE id = $1`, [cur.id, clock()]);
      const code = newApprovalCode();
      const expires = new Date(now() + config.age.consentRequestTtlMs);
      await tx.query(`INSERT INTO parental_consents (child_user_id, status, code_hash, expires_at, requested_at) VALUES ($1,'requested',$2,$3,$4)`, [childId, sha256Hex(code), expires, clock()]);
      return { code, expiresAt: expires.toISOString(), status: 'requested' as const, verified: false as const };
    });
  }

  async function requireAdultApprover(tx: Db, parentId: string): Promise<UserAge> {
    const p = await loadUser(tx, parentId, true);
    if (p.deletion_requested_at) throw forbidden('account_pending_deletion', 'An account with a pending deletion request cannot approve.');
    const c = dto(p);
    if (!c.canApproveChildren) throw forbidden('approver_not_adult', 'Only a Petali ID whose date of birth shows an adult can give parental consent.');
    if (!p.email_verified_at) throw forbidden('email_not_verified', 'Confirm your email address first: parental consent can only come from an account with a verified email.');
    return p;
  }

  async function findByCode(tx: Db, code: string): Promise<Row | undefined> {
    if (!CODE_RE.test(code)) return undefined;
    return (await tx.query<Row>('SELECT * FROM parental_consents WHERE code_hash = $1 FOR UPDATE', [sha256Hex(code)])).rows[0];
  }

  async function decide(parentId: string, code: string, action: 'approve' | 'reject') {
    const outcome = await withTransaction(pool, async (tx) => {
      const parent = await requireAdultApprover(tx, parentId);
      const row = await findByCode(tx, code);
      if (!row) throw notFound('consent_request_not_found', 'This approval code is not valid.');
      if (row.child_user_id === parentId) throw forbidden('cannot_approve_self', 'You cannot give parental consent for your own account.');
      if (row.status === 'approved' && row.parent_user_id === parentId && action === 'approve') return { kind: 'approved' as const, childId: row.child_user_id, again: true };
      const st = effective(row);
      if (st === 'expired') { await tx.query(`UPDATE parental_consents SET status = 'expired', code_hash = NULL, decided_at = COALESCE(decided_at, $2) WHERE id = $1 AND status = 'requested'`, [row.id, clock()]); return { kind: 'expired' as const }; }
      if (st !== 'requested') throw conflict('consent_request_closed', 'This approval request is no longer open.');
      const child = await loadUser(tx, row.child_user_id);
      if (!dto(child).consentRequired) { await tx.query(`UPDATE parental_consents SET status = 'expired', code_hash = NULL, decided_at = $2 WHERE id = $1`, [row.id, clock()]); throw conflict('consent_not_required', 'This account no longer needs parental consent.'); }
      if (action === 'reject') {
        await tx.query(`UPDATE parental_consents SET status = 'rejected', parent_user_id = $2, code_hash = NULL, decided_at = $3 WHERE id = $1`, [row.id, parent.id, clock()]);
        return { kind: 'rejected' as const, childId: row.child_user_id };
      }
      const validUntil = config.age.consentValidityMs > 0 ? new Date(now() + config.age.consentValidityMs) : null;
      await tx.query(`UPDATE parental_consents SET status = 'approved', parent_user_id = $2, code_hash = NULL, decided_at = $3, valid_until = $4 WHERE id = $1`, [row.id, parent.id, clock(), validUntil]);
      return { kind: 'approved' as const, childId: row.child_user_id, again: false };
    });
    if (outcome.kind === 'expired') throw new AppError(410, 'consent_request_expired', 'This approval request has expired. The child can ask for a new code.');
    const child = await loadUser(pool, outcome.childId);
    return { status: outcome.kind, verified: outcome.kind === 'approved', child: { petaliId: child.petali_id, displayName: child.display_name } };
  }

  // A parent takes consent back. From that moment the child's cloud features (sync, devices, family) stop; nothing is deleted.
  async function withdraw(parentId: string, childPetaliId: string) {
    return withTransaction(pool, async (tx) => {
      await loadUser(tx, parentId, true);
      const child = (await tx.query<{ id: string }>('SELECT id FROM users WHERE petali_id = $1', [childPetaliId.trim().toUpperCase()])).rows[0];
      const row = child ? (await tx.query<Row>(`SELECT * FROM parental_consents WHERE child_user_id = $1 AND status = 'approved' AND parent_user_id = $2 FOR UPDATE`, [child.id, parentId])).rows[0] : undefined;
      if (!row) throw notFound('consent_not_found', 'No parental consent given by you was found for this account.');
      await tx.query(`UPDATE parental_consents SET status = 'withdrawn', withdrawn_at = $2, withdrawn_reason = 'parent_withdrew', code_hash = NULL WHERE id = $1`, [row.id, clock()]);
      return { status: 'withdrawn' as const, verified: false as const };
    });
  }

  async function listChildren(parentId: string) {
    const r = await pool.query<{ petali_id: string; display_name: string | null; status: string; decided_at: Date | null; valid_until: Date | null }>(
      `SELECT u.petali_id, u.display_name, c.status, c.decided_at, c.valid_until FROM parental_consents c JOIN users u ON u.id = c.child_user_id
       WHERE c.parent_user_id = $1 AND c.status IN ('approved','withdrawn') ORDER BY c.decided_at DESC`, [parentId]);
    return r.rows.map((x) => ({ petaliId: x.petali_id, displayName: x.display_name, status: x.status === 'approved' && x.valid_until && x.valid_until.getTime() <= now() ? 'expired' : x.status, decidedAt: x.decided_at ? x.decided_at.toISOString() : null }));
  }

  // The date of birth can be given ONCE (an existing account that has none, or an account created through Google). It cannot be edited
  // afterwards through the API: changing it would be a way around the consent step. A correction is handled by the operator on request.
  async function setDateOfBirth(userId: string, value: unknown) {
    const parsed = parseDateOfBirth(value, clock());
    if (!parsed.ok) {
      const msg = { format: 'Enter the date as YYYY-MM-DD.', invalid_date: 'That date does not exist.', future: 'The date of birth cannot be in the future.', too_old: 'Enter a valid date of birth.' }[parsed.reason];
      throw badRequest('invalid_date_of_birth', msg, { fields: [{ field: 'dateOfBirth', message: msg }] });
    }
    const res = await pool.query(`UPDATE users SET date_of_birth = $2 WHERE id = $1 AND date_of_birth IS NULL`, [userId, parsed.value]);
    if (!res.rowCount) { await loadUser(pool, userId); throw conflict('date_of_birth_already_set', 'The date of birth was already given and cannot be changed here. Contact Petali Support to correct it.'); }
    return statusFor(userId);
  }

  // Feature gate: sync, devices and family need (1) a date of birth when one is required and (2) verified parental consent for a child account.
  const gate: RequestHandler = async (req, _res, next) => {
    try {
      const userId = (req.auth as { userId: string } | undefined)?.userId; if (!userId) return next();
      const u = await loadUser(pool, userId); const c = dto(u);
      if (u.date_of_birth === null && u.dob_required) return next(new AppError(403, 'date_of_birth_required', 'Give your date of birth first.'));
      if (!c.consentRequired) return next();
      const st = effective(await latest(pool, userId));
      if (st === 'approved') return next();
      next(new AppError(403, 'parental_consent_required', 'This account needs a parent or guardian\'s approval before it can use cloud features.', { details: { status: st } }));
    } catch (err) { next(err); }
  };

  async function withdrawForParent(tx: PoolClient, parentId: string): Promise<number> {
    const r = await tx.query(`UPDATE parental_consents SET status = 'withdrawn', withdrawn_at = $2, withdrawn_reason = 'parent_account_deleted', code_hash = NULL WHERE parent_user_id = $1 AND status = 'approved'`, [parentId, clock()]);
    return r.rowCount ?? 0;
  }

  return { statusFor, requestApproval, approve: (p: string, c: string) => decide(p, c, 'approve'), reject: (p: string, c: string) => decide(p, c, 'reject'), withdraw, listChildren, setDateOfBirth, gate, classifyUser: async (id: string): Promise<Classification> => dto(await loadUser(pool, id)), classifyIn: async (db: Db, id: string): Promise<Classification> => dto(await loadUser(db, id)), withdrawForParent, policy };
}
export type ConsentService = ReturnType<typeof createConsentService>;
