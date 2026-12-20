import type { Config } from '../config/env';
import type { Logger } from './logger';

// Email delivery (1.5.0 Phase 6). One small interface, one real provider (Resend, over its HTTPS API: no extra dependency), and an explicit
// "not configured" state. The caller always learns the TRUTH: send() resolves only after the provider accepted the message and rejects with a
// MailError otherwise. Nothing here ever pretends a message was delivered, and the API key never leaves this module (it is not logged).
// from / replyTo / idempotencyKey are optional and only used by Alex (1.7.0 Phase 3); without them a message is sent exactly as before (the configured EMAIL_FROM / EMAIL_REPLY_TO).
// idempotencyKey: Resend's Idempotency-Key header (1-256 characters, remembered for 24 hours): the same key with the same body never produces a second email.
export type MailMessage = { to: string; subject: string; text: string; html: string; from?: string; replyTo?: string; idempotencyKey?: string; headers?: Record<string, string> };
export type MailErrorCode = 'not_configured' | 'provider_rejected' | 'provider_unreachable' | 'invalid_message';
export class MailError extends Error {
  constructor(public readonly code: MailErrorCode, message: string, public readonly providerStatus?: number, public readonly providerName?: string, public readonly hint?: string) { super(message); this.name = 'MailError'; }
}

// Turns what Resend answered into the likely cause and the fix. Resend answers { statusCode, name, message }; these are the causes that make "registration emails do not
// arrive" in practice. Pure function: no secrets or recipient addresses go in or out (email addresses are removed from the message before it is logged).
export function diagnoseProviderError(status: number, name: string | undefined, message: string | undefined): string {
  const m = (message ?? '').toLowerCase(); const n = (name ?? '').toLowerCase();
  if (status === 401 || n === 'missing_api_key' || n === 'invalid_api_key' || m.includes('api key is invalid')) return 'The API key (EMAIL_API_KEY) is missing, wrong or revoked: create a new key in Resend (Sending access is enough) and set it on the server.';
  if (m.includes('only send testing emails to your own') || m.includes('testing emails')) return 'The Resend account is still in testing mode for this sender: with the shared onboarding@resend.dev sender (or an unverified domain) Resend delivers ONLY to the account owner\'s own address. Verify a domain in Resend and use an address on it as EMAIL_FROM.';
  if (m.includes('domain is not verified') || m.includes('not verified') || n === 'validation_error' && m.includes('from')) return 'The sender domain in EMAIL_FROM is not verified in Resend. Add the domain in Resend, publish the SPF (TXT) and DKIM (CNAME/TXT) records it shows at your DNS provider, wait until the domain says Verified, then use an address on that domain as EMAIL_FROM.';
  if (status === 403) return 'Resend refused the request (403): usually the sender domain is not verified or the key is restricted to another domain. Check the domain status and the key permissions in Resend.';
  if (status === 422) return 'Resend rejected the message content (422): check that EMAIL_FROM is a valid address ("Name <address@your-domain>") and that the recipient address is valid.';
  if (status === 429) return 'Resend rate limit reached: sending too fast for the plan; messages are retried by the user pressing resend.';
  if (status >= 500) return 'Resend had a problem on its side (5xx): try again later.';
  return 'Unexpected answer from Resend; see the status and message.';
}
const scrub = (v: unknown): string | undefined => (typeof v === 'string' ? v.replace(/[^\s@<>"']+@[^\s@<>"']+/g, '<address>').slice(0, 300) : undefined);
export type Mailer = { readonly configured: boolean; send(message: MailMessage): Promise<void> };

export function createMailer(config: Config['email'], log: Logger, fetchImpl: typeof fetch = fetch): Mailer {
  if (config.provider === 'none' || !config.apiKey || !config.from) {
    return { configured: false, async send() { throw new MailError('not_configured', 'Email delivery is not configured on this server.'); } };
  }
  const { apiKey, from, replyTo, apiUrl, timeoutMs } = config;
  return {
    configured: true,
    async send(m) {
      if (m.idempotencyKey !== undefined && !(m.idempotencyKey.length >= 1 && m.idempotencyKey.length <= 256 && /^[\x21-\x7e]+$/.test(m.idempotencyKey))) throw new MailError('invalid_message', 'The idempotency key must be 1-256 visible ASCII characters.');
      if ([m.to, m.subject, m.from ?? '', m.replyTo ?? ''].some((v) => /[\r\n\0]/.test(v))) throw new MailError('invalid_message', 'Header values must not contain line breaks.');
      if (m.headers) for (const [k, v] of Object.entries(m.headers)) if (!/^[A-Za-z0-9-]{1,60}$/.test(k) || /[\r\n\0]/.test(v) || v.length > 1000) throw new MailError('invalid_message', 'Invalid header.');
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeoutMs);
      let res: Response;
      try {
        res = await fetchImpl(`${apiUrl}/emails`, {
          method: 'POST', signal: ctl.signal,
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'user-agent': 'petali-cloud', ...(m.idempotencyKey ? { 'idempotency-key': m.idempotencyKey } : {}) },
          body: JSON.stringify({ from: m.from ?? from, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...((m.replyTo ?? replyTo) ? { reply_to: m.replyTo ?? replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}) }),
        });
      } catch (err) {
        log.warn({ reason: (err as Error).name === 'AbortError' ? 'timeout' : 'network' }, 'email provider unreachable');
        throw new MailError('provider_unreachable', 'The email provider could not be reached.');
      } finally { clearTimeout(timer); }
      if (!res.ok) {
        // The provider's answer says why (unverified sender domain, testing-mode restriction, bad key). Log status, error name, message and the likely fix; never the key
        // and never a recipient address (they are scrubbed out of the provider's message).
        let name: string | undefined; let msg: string | undefined;
        try { const j = (await res.json()) as { name?: unknown; message?: unknown }; name = scrub(j.name); msg = scrub(j.message); } catch { /* the body was not JSON */ }
        const hint = diagnoseProviderError(res.status, name, msg);
        log.warn({ status: res.status, providerError: name, providerMessage: msg, hint }, 'email provider rejected the message');
        throw new MailError('provider_rejected', 'The email provider did not accept the message.', res.status, name, hint);
      }
    },
  };
}
