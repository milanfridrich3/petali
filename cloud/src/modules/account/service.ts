import type { Pool } from 'pg';
import { isUniqueViolation, withTransaction } from '../../db/pool';
import { normalizeEmail } from '../../lib/email';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { sha256Hex } from '../../lib/crypto';
import type { Logger } from '../../lib/logger';
import type { Mailer } from '../../lib/mailer';
import { accountDeletedEmail } from '../../lib/email-templates';
import { passwordProblem, type PasswordHasher } from '../auth/passwords';
import type { AuthService, ClientInfo } from '../auth/service';
import { toSessionDto, type SessionRow, type UserRow } from './dto';

// Cloud account preferences (schema version 1). Only keys listed here are ever stored; they are preferences of the
// ACCOUNT and are kept in Petali Cloud, separate from the local settings of the desktop app.
export const SETTINGS_SCHEMA_VERSION = 1;
export type AccountSettings = { language: 'cs' | 'en' | null; securityAlerts: boolean };
export const DEFAULT_SETTINGS: AccountSettings = { language: null, securityAlerts: true };

function normalizeSettings(raw: unknown): AccountSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    language: o['language'] === 'cs' || o['language'] === 'en' ? o['language'] : DEFAULT_SETTINGS.language,
    securityAlerts: typeof o['securityAlerts'] === 'boolean' ? o['securityAlerts'] : DEFAULT_SETTINGS.securityAlerts,
  };
}

// A Google-created account has no password to confirm a deletion with, so it must have signed in very recently instead.
export const RECENT_SIGN_IN_MS = 10 * 60_000;

export function createAccountService(deps: { pool: Pool; auth: AuthService; hasher: PasswordHasher; mailer?: Mailer; log?: Logger; newsletter?: { recordWithdrawalOnDeletion(tx: import('pg').PoolClient, userId: string, emailNormalized: string): Promise<boolean> }; now?: () => number }) {
  const { pool, auth, hasher } = deps;
  const toUserDto = (u: UserRow) => auth.userDto(u);
  const clock = deps.now ?? Date.now;

  // Every query below is scoped by the user id taken from the VERIFIED access token. No identifier supplied by the
  // client in a body, path or query is ever used to decide whose data is read or changed.
  async function getUserRow(userId: string): Promise<UserRow> {
    const r = await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    const u = r.rows[0];
    if (!u) throw notFound('account_not_found', 'Account not found.');
    return u;
  }

  const getProfile = async (userId: string) => toUserDto(await getUserRow(userId));

  async function updateProfile(userId: string, patch: { displayName?: string | null }) {
    if (patch.displayName === undefined) return getProfile(userId);
    const r = await pool.query<UserRow>('UPDATE users SET display_name = $2 WHERE id = $1 RETURNING *', [userId, patch.displayName]);
    if (!r.rows[0]) throw notFound('account_not_found', 'Account not found.');
    return toUserDto(r.rows[0]);
  }

  async function changeEmail(userId: string, sessionId: string, input: { newEmail: string; currentPassword: string }, client: ClientInfo) {
    const user = await getUserRow(userId);
    await auth.verifyCurrentPassword(user, input.currentPassword);
    const email = input.newEmail.trim();
    const normalized = normalizeEmail(email);
    if (normalized === user.email_normalized) throw badRequest('email_unchanged', 'That is already your email address.');
    try {
      const updated = await withTransaction(pool, async (tx) => {
        const r = await tx.query<UserRow>('UPDATE users SET email = $2, email_normalized = $3, email_verified_at = NULL, email_changed_at = now() WHERE id = $1 RETURNING *', [userId, email, normalized]);
        // Other signed-in places are signed out: if someone else was using the account, they lose access to it.
        await tx.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'email_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [userId, sessionId]);
        await auth.recordEvent(tx, userId, 'email_changed', client, sessionId);
        return r.rows[0] as UserRow;
      });
      return toUserDto(updated);
    } catch (err) {
      if (isUniqueViolation(err, 'users_email_normalized_key')) throw conflict('email_taken', 'An account with this email already exists.');
      throw err;
    }
  }

  async function changePassword(userId: string, sessionId: string, input: { currentPassword: string; newPassword: string }, client: ClientInfo) {
    const user = await getUserRow(userId);
    await auth.verifyCurrentPassword(user, input.currentPassword);
    if (input.newPassword === input.currentPassword) throw badRequest('password_unchanged', 'Choose a password you are not already using.');
    const problem = passwordProblem(input.newPassword, user.email);
    if (problem) throw badRequest('weak_password', problem);
    const hash = await hasher.hash(input.newPassword);
    let revoked = 0;
    await withTransaction(pool, async (tx) => {
      await tx.query('UPDATE users SET password_hash = $2, password_changed_at = now() WHERE id = $1', [userId, hash]);
      const r = await tx.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [userId, sessionId]);
      revoked = r.rowCount ?? 0;
      await auth.recordEvent(tx, userId, 'password_changed', client, sessionId);
    });
    return { otherSessionsSignedOut: revoked };
  }

  async function getSettings(userId: string) {
    const r = await pool.query<{ settings: unknown; updated_at: Date }>('SELECT settings, updated_at FROM account_settings WHERE user_id = $1', [userId]);
    const row = r.rows[0];
    return { schemaVersion: SETTINGS_SCHEMA_VERSION, settings: normalizeSettings(row?.settings), updatedAt: row ? row.updated_at.toISOString() : null };
  }

  async function updateSettings(userId: string, patch: Partial<AccountSettings>, client: ClientInfo, sessionId: string) {
    const merged = await withTransaction(pool, async (tx) => {
      await tx.query('INSERT INTO account_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
      const cur = await tx.query<{ settings: unknown }>('SELECT settings FROM account_settings WHERE user_id = $1 FOR UPDATE', [userId]);
      const next = { ...normalizeSettings(cur.rows[0]?.settings), ...patch };
      await tx.query('UPDATE account_settings SET settings = $2::jsonb, schema_version = $3 WHERE user_id = $1', [userId, JSON.stringify(next), SETTINGS_SCHEMA_VERSION]);
      await auth.recordEvent(tx, userId, 'settings_changed', client, sessionId);
      return next;
    });
    const fresh = await getSettings(userId);
    return { ...fresh, settings: merged };
  }

  async function listSessions(userId: string, currentSessionId: string) {
    const r = await pool.query<SessionRow>(
      `SELECT id, user_id, device_label, user_agent, ip_address, created_at, last_used_at, expires_at, max_expires_at, revoked_at
         FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() AND max_expires_at > now() ORDER BY last_used_at DESC LIMIT 100`, [userId]);
    return r.rows.map((s) => toSessionDto(s, currentSessionId));
  }

  async function revokeSession(userId: string, currentSessionId: string, targetId: string, client: ClientInfo) {
    // "AND user_id = $2": someone else's session id behaves exactly like one that does not exist.
    const r = await pool.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'revoked_by_user' WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [targetId, userId]);
    if (!r.rowCount) throw notFound('session_not_found', 'Session not found.');
    await auth.recordEvent(pool, userId, 'session_revoked', client, currentSessionId, targetId === currentSessionId ? 'own session' : null);
    return { signedOutCurrent: targetId === currentSessionId };
  }

  async function revokeOtherSessions(userId: string, currentSessionId: string, client: ClientInfo) {
    const r = await pool.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'revoked_by_user' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, [userId, currentSessionId]);
    if (r.rowCount) await auth.recordEvent(pool, userId, 'sessions_revoked', client, currentSessionId, `${r.rowCount} session(s)`);
    return { revoked: r.rowCount ?? 0 };
  }

  async function requestDeletion(userId: string, sessionId: string, password: string, client: ClientInfo) {
    const user = await getUserRow(userId);
    await auth.verifyCurrentPassword(user, password);
    const r = await pool.query<UserRow>('UPDATE users SET deletion_requested_at = COALESCE(deletion_requested_at, now()) WHERE id = $1 RETURNING *', [userId]);
    if (!user.deletion_requested_at) await auth.recordEvent(pool, userId, 'deletion_requested', client, sessionId);
    return toUserDto(r.rows[0] as UserRow);
  }

  async function cancelDeletion(userId: string, sessionId: string, client: ClientInfo) {
    const before = await getUserRow(userId);
    const r = await pool.query<UserRow>('UPDATE users SET deletion_requested_at = NULL WHERE id = $1 RETURNING *', [userId]);
    if (before.deletion_requested_at) await auth.recordEvent(pool, userId, 'deletion_cancelled', client, sessionId);
    return toUserDto(r.rows[0] as UserRow);
  }


  // ---- Account deletion (Phase 1 stabilization) ------------------------------------------------------------------------------------------------------------
  // The whole erasure is ONE transaction: it either completes or leaves the account exactly as it was (a crash, a timeout or an error half-way never
  // leaves a half-deleted account). Order matters:
  //   1. lock the user row (a second deletion / email change / password change waits, then finds the account gone),
  //   2. settle the family relationship (an owner with other members must hand over first; a sole owner's family ends with the account),
  //   3. clean up rows that point at the user WITHOUT cascading (proposals, invitations, audit entries, throttles),
  //   4. delete the users row: ON DELETE CASCADE removes sessions, devices, synced documents, settings, security events, Google link, family membership,
  //   5. leave one anonymous tombstone (hash of the Petali ID only).
  // Sessions go with the user row, so every access token (the server checks the session on each request) and refresh token stops working at once.
  async function deleteAccount(userId: string, sessionId: string, input: { password?: string | undefined; confirmPetaliId: string }, client: ClientInfo) {
    const user = await getUserRow(userId);
    if (input.confirmPetaliId.trim().toUpperCase() !== user.petali_id) throw badRequest('confirmation_mismatch', 'The Petali ID you typed does not match this account.');
    if (user.password_usable === false) {
      const s = await pool.query<{ created_at: Date }>('SELECT created_at FROM sessions WHERE id = $1 AND user_id = $2', [sessionId, userId]);
      const created = s.rows[0]?.created_at;
      if (!created || clock() - created.getTime() > RECENT_SIGN_IN_MS) throw forbidden('recent_sign_in_required', 'For your safety, sign out and sign in again with Google, then delete the account within 10 minutes.');
    } else {
      if (!input.password) throw badRequest('password_required', 'Enter your password to confirm.');
      await auth.verifyCurrentPassword(user, input.password);
    }
    const recipient = { email: user.email, displayName: user.display_name, lang: ((await pool.query<{ settings: { language?: string | null } | null }>('SELECT settings FROM account_settings WHERE user_id = $1', [userId])).rows[0]?.settings?.language) ?? null };
    const result = await withTransaction(pool, async (tx) => {
      const locked = (await tx.query<UserRow>('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
      if (!locked) throw notFound('account_not_found', 'Account not found.');

      // 2. family
      const mem = (await tx.query<{ id: string; family_id: string; is_owner: boolean; role: string }>('SELECT id, family_id, is_owner, role FROM family_members WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
      if (mem) {
        const others = Number((await tx.query<{ n: string }>('SELECT count(*) AS n FROM family_members WHERE family_id = $1 AND user_id <> $2', [mem.family_id, userId])).rows[0]?.n ?? 0);
        if (mem.is_owner && others > 0) throw conflict('family_owner_must_transfer', 'You own a family that has other members. Transfer the ownership to another parent, or dissolve the family, before deleting your account.');
        if (mem.is_owner) {
          // The last member: the family ends with the account, and so does its history (it only describes this one person).
          await tx.query('DELETE FROM family_audit_log WHERE family_id = $1', [mem.family_id]);
          await tx.query('DELETE FROM families WHERE id = $1', [mem.family_id]);
        } else {
          await tx.query(`INSERT INTO family_audit_log (family_id, actor_user_id, target_user_id, action, audience, detail) VALUES ($1, NULL, NULL, 'member_left', 'family', $2::jsonb)`, [mem.family_id, JSON.stringify({ role: mem.role, reason: 'account_deleted' })]);
        }
      }
      // 2b. the family links of this account's own computers go first: during the cascade of step 4 the family_devices trigger would otherwise see a link whose member or computer is
      //     already gone and refuse the whole deletion (found while testing parental rules: a family member with a linked computer could not delete their account).
      await tx.query('DELETE FROM family_devices WHERE member_id IN (SELECT id FROM family_members WHERE user_id = $1)', [userId]);
      // 3. rows that point at the user without cascading
      // Rules this parent set for a child stay in force and stay parent-set: they pass to the family owner (otherwise the deleted account's id would turn into NULL and the rule would
      // look like the child's own, which the child could then switch off). Rows from before 1.7.0 that are still 'pending' are read as active, so they are activated, not deleted.
      await tx.query(`UPDATE family_wellbeing_rules r SET proposed_by = o.user_id, status = 'active', pending_config = NULL, pending_by = NULL FROM family_members o WHERE o.family_id = r.family_id AND o.is_owner AND o.user_id <> $1::uuid AND r.proposed_by = $1::uuid`, [userId]);
      await tx.query('UPDATE family_wellbeing_rules SET pending_config = NULL, pending_by = NULL WHERE pending_by = $1', [userId]);       // a proposed change by the deleted parent
      await tx.query(`DELETE FROM family_invitations WHERE invited_by = $1 AND status = 'pending'`, [userId]);                             // open invitations sent by the deleted account
      await tx.query('DELETE FROM family_invitations WHERE invitee_email_normalized = $1', [locked.email_normalized]);                     // invitations addressed to its email
      await tx.query(`DELETE FROM family_audit_log WHERE (actor_user_id = $1 OR target_user_id = $1) AND audience = 'actor'`, [userId]);
      await tx.query('UPDATE family_audit_log SET ip_address = NULL WHERE actor_user_id = $1 OR target_user_id = $1', [userId]);           // the FK then turns both ids into NULL
      await auth.clearThrottles(tx, userId, locked.email_normalized);
      // 3b. children this account approved lose their parental consent (they stay restricted until another adult approves); the consent rows of THIS account as a child go with it (cascade)
      await tx.query(`UPDATE parental_consents SET status = 'withdrawn', withdrawn_at = now(), withdrawn_reason = 'parent_account_deleted', code_hash = NULL WHERE parent_user_id = $1 AND status = 'approved'`, [userId]);
      // 3c. a subscription ends with the account: write the withdrawal into the consent log before the subscription row cascades away
      if (deps.newsletter) await deps.newsletter.recordWithdrawalOnDeletion(tx, userId, locked.email_normalized);
      // 4. the account itself (cascades)
      await tx.query('DELETE FROM users WHERE id = $1', [userId]);
      // 5. anonymous tombstone
      const t = await tx.query<{ deleted_at: Date }>(`INSERT INTO account_deletions (petali_id_hash, method) VALUES ($1, 'self_service') RETURNING deleted_at`, [sha256Hex(locked.petali_id)]);
      return { deletedAt: (t.rows[0] as { deleted_at: Date }).deleted_at };
    });
    void client;
    // Best effort, after the commit: a security notice to the address the account used. The address is not kept anywhere; a mail problem never undoes the deletion.
    if (deps.mailer?.configured) {
      try { await deps.mailer.send({ to: recipient.email, ...accountDeletedEmail({ displayName: recipient.displayName, lang: recipient.lang }) }); }
      catch { deps.log?.warn('account deletion notice could not be sent'); }
    }
    deps.log?.info({ event: 'account_deleted' }, 'account deleted');
    return { deleted: true as const, deletedAt: result.deletedAt.toISOString() };
  }

  async function listSecurityEvents(userId: string, limit: number) {
    const r = await pool.query<{ type: string; ip_address: string | null; user_agent: string | null; detail: string | null; created_at: Date }>(
      'SELECT type, ip_address, user_agent, detail, created_at FROM security_events WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2', [userId, limit]);
    return r.rows.map((e) => ({ type: e.type, ipAddress: e.ip_address, detail: e.detail, createdAt: e.created_at.toISOString() }));
  }

  return { getProfile, updateProfile, changeEmail, changePassword, getSettings, updateSettings, listSessions, revokeSession, revokeOtherSessions, requestDeletion, cancelDeletion, deleteAccount, listSecurityEvents };
}

export type AccountService = ReturnType<typeof createAccountService>;
