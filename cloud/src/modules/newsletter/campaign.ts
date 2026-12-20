import type { Pool } from 'pg';
import type { Config } from '../../config/env';
import { newsletterEmail } from '../../lib/email-templates';
import type { Logger } from '../../lib/logger';
import { MailError, type Mailer } from '../../lib/mailer';
import type { NewsletterService } from './service';

export type CampaignInput = { subject: string; body: string; dryRun: boolean; force?: boolean; resumeCampaignId?: string; delayMs?: number };
export type CampaignResult = { dryRun: boolean; campaignId: string | null; eligible: number; sent: number; skippedUnsubscribed: number; failed: number };

// Sends ONE newsletter to the people who subscribed. Safety rules (all tested):
//   * recipients = status 'subscribed' AND verified email AND no pending account deletion; nobody else, ever;
//   * the subscription is re-read immediately before EACH message, so someone who unsubscribes while a campaign runs gets nothing more;
//   * one message per person per campaign (primary key + idempotency key), so a stopped campaign can be resumed without duplicates;
//   * at most one campaign per NEWSLETTER_MIN_INTERVAL_DAYS (default 25) unless the operator passes force;
//   * every message carries the footer with the unsubscribe link and the RFC 8058 List-Unsubscribe headers.
export async function runCampaign(deps: { pool: Pool; mailer: Mailer; config: Config; log: Logger; newsletter: NewsletterService; now?: () => number; sleep?: (ms: number) => Promise<void> }, input: CampaignInput): Promise<CampaignResult> {
  const { pool, mailer, config, log, newsletter } = deps; const now = deps.now ?? Date.now; const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const subject = input.subject.trim(); const body = input.body.trim();
  if (subject.length < 1 || subject.length > 200 || /[\r\n\0]/.test(subject)) throw new Error('The subject must be 1-200 characters on one line.');
  if (body.length < 20) throw new Error('The newsletter body is empty or too short.');

  const eligibleSql = `SELECT s.user_id, u.email, u.display_name FROM newsletter_subscriptions s JOIN users u ON u.id = s.user_id
     WHERE s.status = 'subscribed' AND u.email_verified_at IS NOT NULL AND u.deletion_requested_at IS NULL`;
  const eligible = (await pool.query(eligibleSql)).rowCount ?? 0;
  if (input.dryRun) return { dryRun: true, campaignId: null, eligible, sent: 0, skippedUnsubscribed: 0, failed: 0 };

  if (!mailer.configured) throw new Error('Email delivery is not configured (EMAIL_PROVIDER / EMAIL_API_KEY / EMAIL_FROM).');
  let campaignId = input.resumeCampaignId ?? null;
  if (!campaignId) {
    const last = (await pool.query<{ started_at: Date }>('SELECT started_at FROM newsletter_campaigns ORDER BY started_at DESC LIMIT 1')).rows[0];
    const minMs = config.newsletter.minIntervalDays * 86_400_000;
    if (last && now() - last.started_at.getTime() < minMs && !input.force) throw new Error(`The last newsletter was started less than ${config.newsletter.minIntervalDays} days ago. Newsletters are sent rarely; pass force to override.`);
    campaignId = (await pool.query<{ id: string }>('INSERT INTO newsletter_campaigns (subject) VALUES ($1) RETURNING id', [subject])).rows[0]!.id;
  }
  const todo = await pool.query<{ user_id: string; email: string }>(
    `${eligibleSql} AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.campaign_id = $1 AND d.user_id = s.user_id AND d.status IN ('sent','skipped_unsubscribed')) ORDER BY s.user_id`, [campaignId]);
  const res: CampaignResult = { dryRun: false, campaignId, eligible: todo.rowCount ?? 0, sent: 0, skippedUnsubscribed: 0, failed: 0 };
  const record = (uid: string, status: string) => pool.query(`INSERT INTO newsletter_deliveries (campaign_id, user_id, status) VALUES ($1,$2,$3) ON CONFLICT (campaign_id, user_id) DO UPDATE SET status = EXCLUDED.status, sent_at = now()`, [campaignId, uid, status]);
  for (const row of todo.rows) {
    // Re-check right before sending: an unsubscribe that happened a moment ago must be respected.
    const still = (await pool.query(`SELECT 1 FROM newsletter_subscriptions s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1 AND s.status = 'subscribed' AND u.email_verified_at IS NOT NULL AND u.deletion_requested_at IS NULL`, [row.user_id])).rowCount;
    if (!still) { await record(row.user_id, 'skipped_unsubscribed'); res.skippedUnsubscribed += 1; continue; }
    const token = newsletter.tokenFor(row.user_id);
    const web = `${config.newsletter.webBaseUrl}/id/unsubscribe?token=${encodeURIComponent(token)}`;
    const headers: Record<string, string> = config.newsletter.apiBaseUrl
      ? { 'List-Unsubscribe': `<${config.newsletter.apiBaseUrl}/v1/newsletter/unsubscribe/one-click?token=${encodeURIComponent(token)}>, <${web}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
      : { 'List-Unsubscribe': `<${web}>` };
    try {
      const message = { to: row.email, ...newsletterEmail({ subject, body, unsubscribeUrl: web, settingsUrl: `${config.newsletter.webBaseUrl}/id/settings` }), idempotencyKey: `newsletter-${campaignId}-${row.user_id}`, headers };
      // Resend limits requests per second. A 429 is not a failure of the message: wait a moment and send the SAME message again (same idempotency key, so it can never arrive twice).
      try { await mailer.send(message); } catch (e) { if (e instanceof MailError && e.providerStatus === 429) { await sleep(1500); await mailer.send(message); } else throw e; }
      await record(row.user_id, 'sent'); res.sent += 1;
    } catch (err) { await record(row.user_id, 'failed'); res.failed += 1; log.warn({ code: (err as { code?: string }).code ?? 'unknown' }, 'newsletter message failed'); }
    if (input.delayMs) await sleep(input.delayMs);
  }
  await pool.query('UPDATE newsletter_campaigns SET finished_at = now() WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.campaign_id = $1 AND d.status = $2)', [campaignId, 'failed']);
  return res;
}
