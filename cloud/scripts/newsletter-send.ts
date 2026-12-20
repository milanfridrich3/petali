// Sends the Petali Newsletter. Run by the OWNER on purpose (never from the app):
//   npm run newsletter:send -- --subject "Petali tips, January" --body-file ./january.txt            (dry run: counts only, nothing is sent)
//   npm run newsletter:send -- --subject "..." --body-file ./january.txt --send                       (really sends)
//   add --resume <campaignId> to continue a stopped campaign without sending anyone twice; --force skips the "once a month" guard.
// It needs the same environment as the API (DATABASE_URL, EMAIL_*, NEWSLETTER_API_BASE_URL). The body is plain text; blank lines separate paragraphs.
import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config/env';
import { createPool } from '../src/db/pool';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { runCampaign } from '../src/modules/newsletter/campaign';
import { createNewsletterService } from '../src/modules/newsletter/service';

function arg(name: string): string | undefined { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; }
const has = (name: string): boolean => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const subject = arg('subject'); const file = arg('body-file');
  if (!subject || !file) { console.error('Usage: newsletter-send --subject "..." --body-file file.txt [--send] [--resume <id>] [--force]'); process.exit(2); }
  const config = loadConfig(); const log = createLogger(config.logLevel); const pool = createPool(config);
  try {
    const newsletter = createNewsletterService({ pool, log, secret: config.newsletter.tokenSecret });
    const r = await runCampaign({ pool, mailer: createMailer(config.email, log), config, log, newsletter }, { subject, body: readFileSync(file, 'utf8'), dryRun: !has('send'), force: has('force'), ...(arg('resume') ? { resumeCampaignId: arg('resume') as string } : {}), delayMs: 250 });
    console.log(r.dryRun ? `DRY RUN: ${r.eligible} eligible subscriber(s). Nothing was sent. Add --send to send.` : `Campaign ${r.campaignId}: sent ${r.sent}, skipped (unsubscribed meanwhile) ${r.skippedUnsubscribed}, failed ${r.failed}.`);
    if (!r.dryRun && r.failed) console.log(`Some messages failed. Re-run with --resume ${r.campaignId} --send to retry only those.`);
  } finally { await pool.end(); }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
