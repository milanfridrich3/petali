// npm run email:check [-- --to you@example.com] [-- --kind verification|login-code|new-login|deleted|family|newsletter]
// Checks the REAL email set-up with the REAL provider (Resend) from the machine that runs it (use the same environment variables as the server). Sends nothing unless --to is given.
//   1. the configuration the server would use (provider, key present, sender, link base);
//   2. whether the sender's domain is registered AND verified in Resend (needs a full-access key; a "sending only" key cannot list domains, which is reported, not an error);
//   3. with --to: one real message through the same code path the server uses, and Resend's exact answer (including why it refuses and what to change).
// Nothing secret is printed. Exit code 0 = everything checked passed, 1 = something is wrong.
import { loadConfig } from '../src/config/env';
import { accountDeletedEmail, familyInvitationEmail, loginCodeEmail, newLoginEmail, newsletterEmail, verificationEmail } from '../src/lib/email-templates';
import { createMailer, MailError } from '../src/lib/mailer';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const ok = (s: string) => console.log(`  [ok]   ${s}`); const bad = (s: string) => { console.log(`  [FAIL] ${s}`); failed = true; }; const info = (s: string) => console.log(`  [info] ${s}`);
let failed = false;

async function main() {
  console.log('Petali email check');
  const cfg = loadConfig(process.env).email;
  if (cfg.provider === 'none') bad('EMAIL_PROVIDER is "none": the server sends NO email at all (registration shows "email delivery is off"). Set EMAIL_PROVIDER=resend, EMAIL_API_KEY and EMAIL_FROM.');
  else ok(`provider: ${cfg.provider}`);
  if (!cfg.apiKey) bad('EMAIL_API_KEY is not set.'); else ok('EMAIL_API_KEY is set (not shown)');
  if (!cfg.from) bad('EMAIL_FROM is not set (e.g. "Petali <noreply@your-domain>").'); else ok(`EMAIL_FROM: ${cfg.from}`);
  ok(`links in emails point to: ${cfg.verifyBaseUrl}  (first WEB_ALLOWED_ORIGINS entry)`);
  const full = loadConfig(process.env);
  if (full.alex.from) { ok(`Alex sender: ${full.alex.from}`); if (/^\s*(?:[^<]*<)?alex@/i.test(process.env['ALEX_EMAIL_FROM'] ?? '')) info('ALEX_EMAIL_FROM still names the old alex@ address; the server already sends from noreply@ on the same domain. Update the variable so the setting matches.'); }
  else info('Alex sender: not set (set ALEX_EMAIL_DOMAIN, or ALEX_EMAIL_FROM="Petali Alex <noreply@your-domain>")');
  if (full.alex.replyTo) ok(`Alex Reply-To: ${full.alex.replyTo}`); else info('ALEX_EMAIL_REPLY_TO is not set: replies to Alex emails go nowhere. Recommended: the support address.');
  if (full.support.enabled) { ok(`support inbox ON: address ${full.support.address}, notifications to ${full.support.notifyTo}, from ${full.support.notifyFrom}`); info('Also check in Resend: Receiving is enabled for the domain, its MX record is published, and a webhook for email.received points to /v1/support/inbound/resend.'); }
  else info('support inbox OFF (SUPPORT_WEBHOOK_SECRET is not set).');
  if (cfg.provider === 'none' || !cfg.apiKey || !cfg.from) { process.exit(1); }

  const domain = /@([^>\s]+)>?\s*$/.exec(cfg.from)?.[1]?.toLowerCase();
  if (domain === 'resend.dev') info('EMAIL_FROM uses the shared resend.dev test sender: Resend then delivers ONLY to the address that owns the Resend account. Real users will not receive anything. Use your own verified domain.');
  else if (domain) {
    try {
      const r = await fetch(`${cfg.apiUrl}/domains`, { headers: { authorization: `Bearer ${cfg.apiKey}` } });
      if (r.status === 401 || r.status === 403) info('This key is send-only and cannot list domains (normal for a restricted key). Domain status was not checked; the test message below proves it.');
      else if (!r.ok) bad(`Resend answered ${r.status} when listing domains.`);
      else {
        const list = ((await r.json()) as { data?: { name: string; status: string }[] }).data ?? [];
        const d = list.find((x) => x.name.toLowerCase() === domain || domain.endsWith(`.${x.name.toLowerCase()}`));
        if (!d) bad(`The domain ${domain} is NOT in this Resend account. Add it at resend.com/domains and publish the DNS records it shows.`);
        else if (d.status !== 'verified') bad(`The domain ${d.name} is "${d.status}" in Resend, not "verified". Publish the SPF + DKIM records Resend shows and press Verify.`);
        else ok(`sender domain ${d.name} is verified in Resend`);
      }
    } catch (e) { bad(`Could not reach Resend: ${(e as Error).message} (is outbound HTTPS to ${cfg.apiUrl} allowed from this machine?)`); }
  }

  const to = arg('to');
  if (!to) { info('No --to given: nothing was sent. Re-run with --to you@example.com to send one real message.'); process.exit(failed ? 1 : 0); }
  const kinds: Record<string, () => { subject: string; text: string; html: string }> = {
    verification: () => verificationEmail({ displayName: 'Test', link: `${cfg.verifyBaseUrl}/id/verify?token=TEST`, ttlHours: 24 }),
    'login-code': () => loginCodeEmail({ displayName: 'Test', code: '123456', ttlMinutes: 10, purpose: 'login' }),
    'new-login': () => newLoginEmail({ displayName: 'Test', whenUtc: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', browser: 'Chrome on Windows', network: '203.0.113.x', securityUrl: `${cfg.verifyBaseUrl}/id/settings` }),
    deleted: () => accountDeletedEmail({ displayName: 'Test' }),
    family: () => familyInvitationEmail({ inviterName: 'Test', familyName: 'Test family', role: 'parent', code: 'TEST-CODE', ttlDays: 7 }),
    newsletter: () => newsletterEmail({ subject: 'Petali Newsletter test', body: 'This is a test.\n\nSecond paragraph.', unsubscribeUrl: `${cfg.verifyBaseUrl}/unsubscribe-test`, settingsUrl: `${cfg.verifyBaseUrl}/id/settings` }),
  };
  const kind = arg('kind') ?? 'verification'; const build = kinds[kind];
  if (!build) { bad(`unknown --kind ${kind}; use ${Object.keys(kinds).join(', ')}`); process.exit(1); }
  const noop = { info() {}, warn(o: unknown, m?: string) { console.log('  [log]  ', m, JSON.stringify(o)); }, error() {}, debug() {}, fatal() {}, trace() {}, child() { return noop; }, level: 'info' } as never;
  try { await createMailer(cfg, noop).send({ to, ...build() }); ok(`Resend accepted the "${kind}" message for ${to}. Check the inbox (and spam). Accepted is not delivered: bounces show in the Resend dashboard under Emails.`); }
  catch (e) { if (e instanceof MailError) bad(`${e.code}${e.providerStatus ? ` (HTTP ${e.providerStatus}${e.providerName ? `, ${e.providerName}` : ''})` : ''}${e.hint ? `\n         Likely cause and fix: ${e.hint}` : ''}`); else bad((e as Error).message); }
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
