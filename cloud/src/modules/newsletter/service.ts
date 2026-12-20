import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/pool';
import { normalizeEmail } from '../../lib/email';
import { badRequest, notFound } from '../../lib/errors';
import type { Logger } from '../../lib/logger';

// Petali Newsletter. The rules this module enforces:
//   * Nobody is subscribed unless they ACTIVELY chose it: a person with no row is "not subscribed". The registration checkbox is NOT pre-ticked (a pre-ticked box
//     is not valid consent under GDPR / the Czech Act 480/2004 Coll.), and nothing here ever subscribes an account on its own.
//   * Every change is written to newsletter_events (append-only) in the same transaction as the state change: when, from where, which wording was shown.
//   * Unsubscribing is immediate (one statement) and works without signing in, through a random per-subscriber token of which only the SHA-256 is stored.
//   * A newsletter is only ever sent to subscribed, email-verified accounts (see scripts/newsletter-send.ts), and the status is re-read right before each message.
export const CONSENT_TEXT_VERSION = '2026-12-1';   // bump when the wording shown next to the checkbox / switch changes (it is recorded with each consent)
export type NewsletterSource = 'registration' | 'settings' | 'email_link' | 'one_click' | 'admin';
export type NewsletterState = { subscribed: boolean; subscribedAt: string | null; unsubscribedAt: string | null; consentTextVersion: string | null };

// Unsubscribe token = "nlu_" + account id (base64url) + "." + HMAC-SHA256(server key, "newsletter-unsub:" + id). It cannot be forged without the server key, it is
// the same for every email of one subscriber (old emails keep working) and nothing about it is stored. It identifies the SUBSCRIPTION only: it cannot sign in.
export const TOKEN_RE = /^nlu_[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/;

export type NewsletterService = ReturnType<typeof createNewsletterService>;

export function createNewsletterService(deps: { pool: Pool; log: Logger; secret: string; now?: () => number }) {
  const { pool, log } = deps; const now = (): Date => new Date(deps.now ? deps.now() : Date.now());
  // The evidence log keeps a KEYED hash of the address (not the address) so it can outlive the account without storing it.
  const sig = (userId: string): Buffer => createHmac('sha256', `newsletter-unsub:${deps.secret}`).update(userId).digest();
  const uuidToB64 = (id: string): string => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url');
  const b64ToUuid = (b: string): string | null => { const h = Buffer.from(b, 'base64url').toString('hex'); return h.length === 32 ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : null; };
  const tokenFor = (userId: string): string => `nlu_${uuidToB64(userId)}.${sig(userId).toString('base64url')}`;
  const userIdFromToken = (token: string): string | null => {
    if (!TOKEN_RE.test(token)) return null;
    const [a, b] = token.slice(4).split('.') as [string, string]; const id = b64ToUuid(a); if (!id) return null;
    const given = Buffer.from(b, 'base64url'); const want = sig(id);
    return given.length === want.length && timingSafeEqual(given, want) ? id : null;
  };
  const emailHash = (normalized: string): string => createHmac('sha256', `newsletter-evidence:${deps.secret}`).update(normalized).digest('hex');

  async function recordEvent(tx: PoolClient, userId: string, emailNormalized: string, event: 'subscribed' | 'unsubscribed', source: NewsletterSource, version: string | null): Promise<void> {
    await tx.query('INSERT INTO newsletter_events (user_id, email_hash, event, source, consent_text_version) VALUES ($1,$2,$3,$4,$5)', [userId, emailHash(emailNormalized), event, source, version]);
  }

  // Account deletion ends a subscription too. The subscription row goes with the account (cascade); this writes the matching 'unsubscribed' line into the
  // append-only consent log first, so the evidence shows that consent ended and when, instead of ending on a "subscribed" line. 'admin' is the existing source value
  // for changes made by the system (no schema change).
  async function recordWithdrawalOnDeletion(tx: PoolClient, userId: string, emailNormalized: string): Promise<boolean> {
    const r = await tx.query<{ status: string; consent_text_version: string | null }>('SELECT status, consent_text_version FROM newsletter_subscriptions WHERE user_id = $1 FOR UPDATE', [userId]);
    if (r.rows[0]?.status !== 'subscribed') return false;
    await recordEvent(tx, userId, emailNormalized, 'unsubscribed', 'admin', r.rows[0].consent_text_version);
    return true;
  }

  async function userEmail(tx: Pool | PoolClient, userId: string): Promise<string | null> {
    const r = await tx.query<{ email_normalized: string }>('SELECT email_normalized FROM users WHERE id = $1', [userId]);
    return r.rows[0]?.email_normalized ?? null;
  }

  function dto(row: { status: string; subscribed_at: Date | null; unsubscribed_at: Date | null; consent_text_version: string | null } | undefined): NewsletterState {
    return { subscribed: row?.status === 'subscribed', subscribedAt: row?.subscribed_at?.toISOString() ?? null, unsubscribedAt: row?.unsubscribed_at?.toISOString() ?? null, consentTextVersion: row?.status === 'subscribed' ? row.consent_text_version : null };
  }

  return {
    recordWithdrawalOnDeletion,
    async get(userId: string): Promise<NewsletterState> {
      const r = await pool.query('SELECT status, subscribed_at, unsubscribed_at, consent_text_version FROM newsletter_subscriptions WHERE user_id = $1', [userId]);
      return dto(r.rows[0]);
    },

    // The person's own choice (registration checkbox they ticked, or the switch in settings). Idempotent: choosing what is already the state writes nothing.
    async set(userId: string, subscribed: boolean, source: 'registration' | 'settings', consentVersion: string = CONSENT_TEXT_VERSION): Promise<NewsletterState> {
      if (consentVersion !== CONSENT_TEXT_VERSION) throw badRequest('consent_text_outdated', 'The newsletter wording changed. Reload the page and choose again.');
      return withTransaction(pool, async (tx) => {
        const email = await userEmail(tx, userId); if (!email) throw notFound('not_found', 'Account not found.');
        const cur = (await tx.query<{ status: string }>('SELECT status FROM newsletter_subscriptions WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
        const t = now();
        if (subscribed) {
          if (cur?.status === 'subscribed') { /* already subscribed: nothing to record */ }
          else if (cur) { await tx.query(`UPDATE newsletter_subscriptions SET status='subscribed', consent_text_version=$2, subscribed_at=$3, unsubscribed_at=NULL WHERE user_id=$1`, [userId, consentVersion, t]); await recordEvent(tx, userId, email, 'subscribed', source, consentVersion); }
          else { await tx.query(`INSERT INTO newsletter_subscriptions (user_id, status, consent_text_version, subscribed_at) VALUES ($1,'subscribed',$2,$3)`, [userId, consentVersion, t]); await recordEvent(tx, userId, email, 'subscribed', source, consentVersion); }
        } else if (cur?.status === 'subscribed') {
          await tx.query(`UPDATE newsletter_subscriptions SET status='unsubscribed', unsubscribed_at=$2 WHERE user_id=$1`, [userId, t]);
          await recordEvent(tx, userId, email, 'unsubscribed', source, null);
        }
        const row = (await tx.query('SELECT status, subscribed_at, unsubscribed_at, consent_text_version FROM newsletter_subscriptions WHERE user_id = $1', [userId])).rows[0];
        return dto(row);
      });
    },

    tokenFor,

    // Unsubscribe from the email link / one-click request: no sign-in, the token is the credential. Idempotent and immediate. A token that does not check out
    // (or whose account never subscribed or is gone) answers unsubscribe_invalid and reveals nothing about any account.
    async unsubscribeByToken(token: string, source: 'email_link' | 'one_click'): Promise<{ unsubscribed: true }> {
      const uid = userIdFromToken(token); if (!uid) throw badRequest('unsubscribe_invalid', 'This unsubscribe link is not valid.');
      await withTransaction(pool, async (tx) => {
        const r = await tx.query<{ user_id: string; status: string }>('SELECT user_id, status FROM newsletter_subscriptions WHERE user_id = $1 FOR UPDATE', [uid]);
        const row = r.rows[0]; if (!row) throw badRequest('unsubscribe_invalid', 'This unsubscribe link is not valid.');
        if (row.status === 'unsubscribed') return;
        const email = await userEmail(tx, row.user_id);
        await tx.query(`UPDATE newsletter_subscriptions SET status='unsubscribed', unsubscribed_at=$2 WHERE user_id=$1`, [row.user_id, now()]);
        if (email) await recordEvent(tx, row.user_id, email, 'unsubscribed', source, null);
      });
      log.info({ source }, 'newsletter unsubscribe');
      return { unsubscribed: true };
    },

    // Evidence for one account: its own change log (the account holder can read it).
    async history(userId: string): Promise<Array<{ event: string; source: string; consentTextVersion: string | null; at: string }>> {
      const r = await pool.query('SELECT event, source, consent_text_version, created_at FROM newsletter_events WHERE user_id = $1 ORDER BY id', [userId]);
      return r.rows.map((x) => ({ event: x.event, source: x.source, consentTextVersion: x.consent_text_version, at: (x.created_at as Date).toISOString() }));
    },
  };
}
