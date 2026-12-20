import { createHmac, randomInt } from 'node:crypto';
import type { Pool } from 'pg';
import type { Config } from '../../config/env';
import { withTransaction } from '../../db/pool';
import { safeEqual, sha256Hex } from '../../lib/crypto';
import { AppError, conflict, forbidden, tooMany, unauthorized } from '../../lib/errors';
import { loginCodeEmail, newLoginEmail, twoFactorChangeEmail } from '../../lib/email-templates';
import type { Logger } from '../../lib/logger';
import { MailError, type Mailer } from '../../lib/mailer';
import type { UserRow } from '../account/dto';
import type { AuthResult, AuthService, ClientInfo } from './service';

// Email two-factor authentication and new-sign-in notifications (Petali 1.7.0 final corrections).
//
// Two-factor (optional, off by default, independent of the notification setting):
//   * the code is 6 random digits (crypto.randomInt), stored ONLY as a keyed hash (HMAC-SHA-256 of challenge id + code, key derived from the server secret);
//   * it expires after CODE_TTL_MS, works once (consumed_at is set by a single atomic UPDATE, so two parallel guesses cannot both succeed), and a challenge dies after
//     MAX_ATTEMPTS wrong guesses, so 6 digits cannot be brute-forced (5 tries out of 1,000,000 per code; new codes are rate limited per account);
//   * turning it on needs the password AND a code that was really delivered to the address (this proves the mailbox works before anyone can be locked out);
//     turning it off needs the password; switching on shows 8 one-time recovery codes ONCE (hashed in the database) for the case that the mailbox is lost;
//   * a failed delivery never signs anybody in and never reveals the code; the person can ask for a new one or use a recovery code.
// New-sign-in notification (setting securityAlerts, default on, needs a verified address): an email is sent when an account signs in from a browser/device it
// has not used before. "Not used before" is a hash of coarse browser family + operating system + device label, nothing else. The mail states facts (time,
// browser, shortened network address) and does not call the sign-in suspicious; there is no location because no reliable source for one exists here.
const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 3;
const RESEND_COOLDOWN_MS = 60_000;
const CHALLENGES_PER_QUARTER_HOUR = 6;
const RECOVERY_COUNT = 8;
const RECOVERY_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type ChallengeInfo = { challengeId: string; expiresAt: string; resendAvailableAt: string; codeSent: boolean; reason?: 'not_configured' | 'delivery_failed' };
export type TwoFactorLogin = { twoFactorRequired: true; challenge: ChallengeInfo };

export function describeClient(userAgent: string | null, deviceLabel: string | null): { family: string; label: string } {
  const ua = userAgent ?? '';
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'unknown system';
  const browser = /Electron\//.test(ua) ? 'Petali app' : /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : ua ? 'unknown browser' : 'unknown client';
  const family = `${browser}|${os}|${(deviceLabel ?? '').slice(0, 80)}`;
  const label = deviceLabel && !/^Petali ID \(web\)$/i.test(deviceLabel) && browser === 'unknown client' ? deviceLabel : `${browser} on ${os}`;
  return { family, label };
}

export function maskIp(ip: string | null): string | null {
  if (!ip) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.x`;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}:…`;
  return null;
}

export function createSecurityService(deps: { pool: Pool; config: Config; mailer: Mailer; auth: AuthService; log: Logger; now?: () => number }) {
  const { pool, config, mailer, auth, log } = deps; const now = deps.now ?? Date.now;
  const key = sha256Hex(`petali-two-factor:${config.jwtSecret}`);
  const hmac = (a: string, b: string) => createHmac('sha256', key).update(`${a}:${b}`).digest('hex');
  const securityUrl = `${config.email.verifyBaseUrl}/id/settings`;

  async function langOf(userId: string): Promise<string | null> {
    const r = await pool.query<{ settings: { language?: string | null } | null }>('SELECT settings FROM account_settings WHERE user_id = $1', [userId]);
    return r.rows[0]?.settings?.language ?? null;
  }
  const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

  // Sends the code. Resolves with what REALLY happened; never throws for a delivery problem.
  async function mailCode(user: UserRow, code: string, purpose: 'login' | 'enable'): Promise<{ sent: boolean; reason?: 'not_configured' | 'delivery_failed' }> {
    if (!mailer.configured) return { sent: false, reason: 'not_configured' };
    try {
      await mailer.send({ to: user.email, ...loginCodeEmail({ displayName: user.display_name, code, ttlMinutes: Math.round(CODE_TTL_MS / 60_000), purpose, lang: await langOf(user.id) }) });
      return { sent: true };
    } catch (err) {
      if (err instanceof MailError && err.code === 'not_configured') return { sent: false, reason: 'not_configured' };
      if (!(err instanceof MailError)) log.error({ err: (err as Error).message }, 'two-factor email failed unexpectedly');
      return { sent: false, reason: 'delivery_failed' };
    }
  }
  async function mailNotice(user: UserRow, change: 'enabled' | 'disabled' | 'recovery_used'): Promise<void> {
    if (!mailer.configured) return;
    try { await mailer.send({ to: user.email, ...twoFactorChangeEmail({ displayName: user.display_name, change, securityUrl, lang: await langOf(user.id) }) }); }
    catch (err) { log.warn({ change, code: err instanceof MailError ? err.code : 'unexpected' }, 'two-factor notice email not sent'); }
  }

  async function createChallenge(user: UserRow, purpose: 'login' | 'enable', client: ClientInfo, deviceLabel: string | null): Promise<ChallengeInfo> {
    const recent = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM login_challenges WHERE user_id = $1 AND created_at > $2`, [user.id, new Date(now() - 900_000)]);
    if (Number(recent.rows[0]?.n ?? 0) >= CHALLENGES_PER_QUARTER_HOUR) throw tooMany(300, 'too_many_codes', 'Too many verification codes were requested. Wait a few minutes and try again.');
    // an older open code of this account stops working: only the newest one is valid
    await pool.query(`UPDATE login_challenges SET consumed_at = now() WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`, [user.id, purpose]);
    const id = (await pool.query<{ id: string }>('SELECT gen_random_uuid() AS id')).rows[0]!.id;
    const code = newCode(); const expires = new Date(now() + CODE_TTL_MS);
    await pool.query(`INSERT INTO login_challenges (id, user_id, purpose, code_hash, expires_at, device_label, ip_address, user_agent, last_sent_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, user.id, purpose, hmac(id, code), expires, deviceLabel, client.ip, client.userAgent?.slice(0, 300) ?? null, new Date(now())]);
    const m = await mailCode(user, code, purpose);
    return { challengeId: id, expiresAt: expires.toISOString(), resendAvailableAt: new Date(now() + RESEND_COOLDOWN_MS).toISOString(), codeSent: m.sent, ...(m.reason ? { reason: m.reason } : {}) };
  }

  // ---- sign-in -----------------------------------------------------------------------------------------------------------------------------------------
  async function login(input: { email: string; password: string; deviceLabel?: string | undefined }, client: ClientInfo): Promise<AuthResult | TwoFactorLogin> {
    const user = await auth.checkPassword(input, client);
    if (user.two_factor_email_enabled !== true) { const r = await auth.completeLogin(user, client, input.deviceLabel ?? null); void afterLogin(user, client, input.deviceLabel ?? null); return r; }
    return { twoFactorRequired: true, challenge: await createChallenge(user, 'login', client, input.deviceLabel ?? null) };
  }

  type Row = { id: string; user_id: string; purpose: string; code_hash: string; attempts: number; sends: number; expires_at: Date; consumed_at: Date | null; last_sent_at: Date; device_label: string | null };
  const dead = () => unauthorized('code_invalid', 'The code is not valid. Check it and try again, or ask for a new one.');

  async function checkCode(challengeId: string, userId: string | null, purpose: 'login' | 'enable', code: string, client: ClientInfo): Promise<Row> {
    if (!/^[0-9a-f-]{36}$/.test(challengeId)) throw dead();
    const normalized = code.trim().toUpperCase();
    const row = await withTransaction(pool, async (tx) => {
      const r = await tx.query<Row>('SELECT * FROM login_challenges WHERE id = $1 FOR UPDATE', [challengeId]);
      const c = r.rows[0];
      if (!c || c.purpose !== purpose || (userId !== null && c.user_id !== userId) || c.consumed_at) return null;
      if (c.expires_at.getTime() <= now()) { await tx.query('UPDATE login_challenges SET consumed_at = now() WHERE id = $1', [c.id]); return 'expired' as const;
      }
      const isRecovery = purpose === 'login' && RECOVERY_RE.test(normalized);
      let ok = false;
      if (isRecovery) {
        const u = await tx.query<{ id: string }>('UPDATE two_factor_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id', [c.user_id, hmac(`recovery:${c.user_id}`, normalized)]);
        ok = (u.rowCount ?? 0) > 0;
      } else if (/^\d{6}$/.test(normalized)) ok = safeEqual(c.code_hash, hmac(c.id, normalized));
      if (!ok) {
        const attempts = c.attempts + 1;
        await tx.query('UPDATE login_challenges SET attempts = $2::int, consumed_at = CASE WHEN $2::int >= $3::int THEN now() ELSE NULL END WHERE id = $1', [c.id, attempts, MAX_ATTEMPTS]);
        await auth.recordEvent(tx, c.user_id, 'login_failed', client, null, 'two_factor_code');
        return { ...c, attempts, _failed: true } as Row & { _failed: true };
      }
      await tx.query('UPDATE login_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL', [c.id]);
      return { ...c, _recovery: isRecovery } as Row & { _recovery: boolean };
    });
    if (row === null) throw dead();
    if (row === 'expired') throw new AppError(410, 'code_expired', 'This code has expired. Ask for a new one.');
    if ((row as { _failed?: boolean })._failed) {
      const left = MAX_ATTEMPTS - row.attempts;
      throw left > 0 ? unauthorized('code_invalid', `The code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`) : unauthorized('code_locked', 'Too many wrong codes. Sign in again to get a new one.');
    }
    return row;
  }

  async function verifyLogin(input: { challengeId: string; code: string }, client: ClientInfo): Promise<AuthResult> {
    const c = await checkCode(input.challengeId, null, 'login', input.code, client);
    const u = (await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [c.user_id])).rows[0];
    if (!u) throw dead();
    const result = await auth.completeLogin(u, client, c.device_label, (c as { _recovery?: boolean })._recovery ? 'two_factor_recovery_code' : 'two_factor');
    if ((c as { _recovery?: boolean })._recovery) void mailNotice(u, 'recovery_used');
    void afterLogin(u, client, c.device_label);
    return result;
  }

  async function resendLogin(challengeId: string): Promise<ChallengeInfo> {
    if (!/^[0-9a-f-]{36}$/.test(challengeId)) throw dead();
    const r = await pool.query<Row>('SELECT * FROM login_challenges WHERE id = $1', [challengeId]);
    const c = r.rows[0];
    if (!c || c.consumed_at || c.expires_at.getTime() <= now() || c.purpose !== 'login') throw dead();
    const wait = RESEND_COOLDOWN_MS - (now() - c.last_sent_at.getTime());
    if (wait > 0) throw tooMany(Math.ceil(wait / 1000), 'resend_too_soon', 'A code was just sent. Wait a minute before asking for another.');
    if (c.sends >= MAX_SENDS) throw tooMany(300, 'too_many_codes', 'No more codes can be sent for this sign-in. Start again.');
    const u = (await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [c.user_id])).rows[0]; if (!u) throw dead();
    const code = newCode();
    // a NEW code replaces the old one for this challenge (the old one stops working), the attempt counter starts again
    await pool.query('UPDATE login_challenges SET code_hash = $2, attempts = 0, sends = sends + 1, last_sent_at = $3, expires_at = $4 WHERE id = $1 AND consumed_at IS NULL', [c.id, hmac(c.id, code), new Date(now()), new Date(now() + CODE_TTL_MS)]);
    const m = await mailCode(u, code, 'login');
    return { challengeId: c.id, expiresAt: new Date(now() + CODE_TTL_MS).toISOString(), resendAvailableAt: new Date(now() + RESEND_COOLDOWN_MS).toISOString(), codeSent: m.sent, ...(m.reason ? { reason: m.reason } : {}) };
  }

  // ---- settings: turn on / off / recovery codes ----------------------------------------------------------------------------------------------------
  async function userFor(userId: string): Promise<UserRow> {
    const u = (await pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId])).rows[0];
    if (!u) throw forbidden('account_missing', 'This account no longer exists.');
    return u;
  }
  async function status(userId: string) {
    const u = await userFor(userId);
    const n = await pool.query<{ n: string }>('SELECT count(*) AS n FROM two_factor_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [userId]);
    return { enabled: u.two_factor_email_enabled === true, recoveryCodesRemaining: Number(n.rows[0]?.n ?? 0), emailVerified: u.email_verified_at !== null, emailDeliveryAvailable: mailer.configured };
  }

  async function startEnable(userId: string, password: string, client: ClientInfo): Promise<ChallengeInfo> {
    const u = await userFor(userId);
    await auth.verifyCurrentPassword(u, password);
    if (u.two_factor_email_enabled) throw conflict('two_factor_already_enabled', 'Email verification is already on.');
    if (!u.email_verified_at) throw forbidden('email_not_verified', 'Confirm your email address first: the codes are sent to it.');
    if (!mailer.configured) throw new AppError(503, 'email_not_configured', 'Email delivery is not set up on this server, so codes cannot be sent.');
    const c = await createChallenge(u, 'enable', client, null);
    if (!c.codeSent) throw new AppError(502, 'email_delivery_failed', 'The code could not be sent to your email address. Try again in a few minutes.');
    return c;
  }

  function newRecoveryCodes(): string[] {
    return Array.from({ length: RECOVERY_COUNT }, () => { const p = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(0, ALPHABET.length)]).join(''); return `${p()}-${p()}`; });
  }
  async function storeRecoveryCodes(db: Pool | import('pg').PoolClient, userId: string): Promise<string[]> {
    const codes = newRecoveryCodes();
    await db.query('DELETE FROM two_factor_recovery_codes WHERE user_id = $1', [userId]);
    for (const c of codes) await db.query('INSERT INTO two_factor_recovery_codes (user_id, code_hash) VALUES ($1,$2)', [userId, hmac(`recovery:${userId}`, c)]);
    return codes;
  }

  async function confirmEnable(userId: string, input: { challengeId: string; code: string }, client: ClientInfo) {
    await checkCode(input.challengeId, userId, 'enable', input.code, client);
    const codes = await withTransaction(pool, async (tx) => {
      await tx.query('UPDATE users SET two_factor_email_enabled = true, two_factor_enabled_at = now() WHERE id = $1', [userId]);
      const c = await storeRecoveryCodes(tx, userId);
      await auth.recordEvent(tx, userId, 'settings_changed', client, null, 'two_factor_enabled');
      return c;
    });
    void mailNotice(await userFor(userId), 'enabled');
    return { enabled: true, recoveryCodes: codes };
  }

  async function disable(userId: string, password: string, client: ClientInfo) {
    const u = await userFor(userId);
    await auth.verifyCurrentPassword(u, password);
    if (!u.two_factor_email_enabled) throw conflict('two_factor_not_enabled', 'Email verification is not on.');
    await withTransaction(pool, async (tx) => {
      await tx.query('UPDATE users SET two_factor_email_enabled = false, two_factor_enabled_at = NULL WHERE id = $1', [userId]);
      await tx.query('DELETE FROM two_factor_recovery_codes WHERE user_id = $1', [userId]);
      await tx.query(`UPDATE login_challenges SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL`, [userId]);
      await auth.recordEvent(tx, userId, 'settings_changed', client, null, 'two_factor_disabled');
    });
    void mailNotice(u, 'disabled');
    return { enabled: false };
  }

  async function regenerateRecovery(userId: string, password: string, client: ClientInfo) {
    const u = await userFor(userId);
    await auth.verifyCurrentPassword(u, password);
    if (!u.two_factor_email_enabled) throw conflict('two_factor_not_enabled', 'Email verification is not on.');
    const codes = await withTransaction(pool, async (tx) => { const c = await storeRecoveryCodes(tx, userId); await auth.recordEvent(tx, userId, 'settings_changed', client, null, 'recovery_codes_regenerated'); return c; });
    return { recoveryCodes: codes };
  }

  // ---- new-sign-in notification ----------------------------------------------------------------------------------------------------------------------------
  // Registers the device; mails only when it is genuinely new for an account that already had one, the setting is on and the address is verified.
  async function recordDevice(user: { id: string }, client: ClientInfo, deviceLabel: string | null): Promise<boolean> {
    const d = describeClient(client.userAgent, deviceLabel);
    const fp = sha256Hex(`device:${user.id}:${d.family}`);
    const r = await pool.query<{ inserted: boolean; total: string }>(
      `WITH up AS (INSERT INTO login_devices (user_id, fingerprint, user_agent) VALUES ($1,$2,$3) ON CONFLICT (user_id, fingerprint) DO UPDATE SET last_seen_at = now() RETURNING (xmax = 0) AS inserted)
       SELECT (SELECT inserted FROM up) AS inserted, (SELECT count(*) FROM login_devices WHERE user_id = $1) AS total`, [user.id, fp, client.userAgent?.slice(0, 300) ?? null]);
    return r.rows[0]?.inserted === true && Number(r.rows[0]?.total ?? 0) > 1;
  }
  async function afterLogin(user: UserRow, client: ClientInfo, deviceLabel: string | null): Promise<void> {
    try {
      const isNew = await recordDevice(user, client, deviceLabel);
      if (!isNew) return;
      if (!user.email_verified_at || !mailer.configured) return;
      const s = await pool.query<{ settings: { securityAlerts?: boolean; language?: string | null } | null }>('SELECT settings FROM account_settings WHERE user_id = $1', [user.id]);
      const set = s.rows[0]?.settings ?? {};
      if (set.securityAlerts === false) return;
      const d = describeClient(client.userAgent, deviceLabel);
      await mailer.send({ to: user.email, ...newLoginEmail({ displayName: user.display_name, whenUtc: new Date(now()).toISOString().replace('T', ' ').slice(0, 16) + ' UTC', browser: d.label, network: maskIp(client.ip), securityUrl, lang: set.language ?? null }) });
    } catch (err) { log.warn({ err: (err as Error).message }, 'new-sign-in notification not sent'); }     // a notification problem must never affect a sign-in
  }

  async function recordRegistrationDevice(petaliId: string, client: ClientInfo, deviceLabel: string | null): Promise<void> {
    try { const r = await pool.query<{ id: string }>('SELECT id FROM users WHERE petali_id = $1', [petaliId]); if (r.rows[0]) await recordDevice(r.rows[0], client, deviceLabel); } catch (err) { log.warn({ err: (err as Error).message }, 'could not record first device'); }
  }

  return { recordRegistrationDevice, login, verifyLogin, resendLogin, status, startEnable, confirmEnable, disable, regenerateRecovery, afterLogin, recordDevice };
}
export type SecurityService = ReturnType<typeof createSecurityService>;
