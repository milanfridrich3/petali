// Finishes support messages that still have something missing (a body that could not be fetched, an attachment that could not be downloaded, a notification that
// could not be sent). Resend's own webhook retries do this automatically for a while; run this by hand when they are used up:
//   npm run support:retry
// Needs the same environment as the API (DATABASE_URL, EMAIL_*, SUPPORT_*). Safe to run any number of times: a message is never notified twice.
import { loadConfig } from '../src/config/env';
import { createPool } from '../src/db/pool';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { createSupportService } from '../src/modules/support/service';

async function main(): Promise<void> {
  const config = loadConfig(); const log = createLogger(config.logLevel); const pool = createPool(config);
  try {
    if (!config.support.enabled) { console.error('The support inbox is not configured (SUPPORT_WEBHOOK_SECRET, SUPPORT_NOTIFY_TO, EMAIL_*).'); process.exitCode = 2; return; }
    const r = await createSupportService({ pool, config, mailer: createMailer(config.email, log), log }).retryPending();
    console.log(`Checked ${r.checked} message(s), completed ${r.completed}.${r.checked > r.completed ? ' Some still have something missing: run again later or check the Resend dashboard.' : ''}`);
  } finally { await pool.end(); }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
