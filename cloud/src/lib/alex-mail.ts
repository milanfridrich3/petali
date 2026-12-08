import type { Config } from '../config/env';
import type { Logger } from './logger';
import { MailError, type Mailer } from './mailer';

// Alex email delivery (1.7.0 Phase 3). Alex sends through the SAME Resend account and the SAME server-side key as the verification emails (lib/mailer.ts);
// this module adds only what an assistant that mails people on its own needs and what the existing mailer does not do:
//   * the Alex sender identity (ALEX_EMAIL_FROM) - never the Petali one;
//   * ONE logical message = ONE idempotency key. The key is sent to Resend (Idempotency-Key, remembered 24 h) and also remembered here, so a retry, a double click,
//     a repeated job or two requests at once can never produce a second email;
//   * bounded, honest retries: only temporary failures (network, timeout, 429, 5xx) are retried, always with the same key; a rejected message (4xx) is never retried;
//   * a result object instead of an exception: callers learn the truth (sent / failed / not_configured / duplicate) and nothing here can crash a request;
//   * nothing sensitive in logs: no recipient, no key, no subject, no body.
// It does NOT decide what Alex says or when: that is not defined in the project yet (PETALI-ALEX.md, "Decisions needed"). Nothing in the backend calls it yet.
export type AlexMessage = { to: string; subject: string; text: string; html: string; idempotencyKey: string };
export type AlexSendResult =
  | { status: 'sent'; attempts: number }
  | { status: 'duplicate' }                                            // this key was already sent (or is being sent) by this process or accepted by Resend earlier
  | { status: 'not_configured' }
  | { status: 'invalid'; reason: 'recipient' | 'subject' | 'body' | 'key' }
  | { status: 'failed'; attempts: number; code: 'provider_unreachable' | 'provider_rejected' | 'provider_unavailable' | 'rate_limited'; retryable: boolean };
export type AlexMailer = { readonly configured: boolean; send(message: AlexMessage): Promise<AlexSendResult> };

const KEY_RE = /^[\x21-\x7e]{1,256}$/;                                  // what Resend accepts
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const REMEMBER_MS = 24 * 3_600_000;                                      // Resend's own idempotency window
const MAX_REMEMBERED = 5000;

// alex/<kind>/<entity>: stable for the SAME logical message, different for different ones. Anything outside [A-Za-z0-9._:-] in a part is replaced, never passed on.
export function alexIdempotencyKey(kind: string, entityId: string, occasion?: string): string {
  const clean = (v: string) => v.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 80);
  const key = ['alex', clean(kind), clean(entityId), ...(occasion ? [clean(occasion)] : [])].join('/');
  if (!KEY_RE.test(key)) throw new Error('Invalid idempotency key parts');
  return key;
}

export function createAlexMailer(deps: { mailer: Mailer; config: Config['alex']; log: Logger; now?: () => number; sleep?: (ms: number) => Promise<void> }): AlexMailer {
  const { mailer, config, log } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!mailer.configured || !config.from) {
    return { configured: false, async send() { return { status: 'not_configured' }; } };
  }
  const from = config.from;
  const inflight = new Map<string, Promise<AlexSendResult>>();
  const done = new Map<string, number>();                                // key -> time it was accepted

  const prune = () => {
    const t = now();
    for (const [k, at] of done) if (t - at > REMEMBER_MS) done.delete(k);
    while (done.size > MAX_REMEMBERED) { const first = done.keys().next().value; if (first === undefined) break; done.delete(first); }
  };

  async function attemptSend(m: AlexMessage): Promise<AlexSendResult> {
    let attempts = 0;
    for (;;) {
      attempts += 1;
      try {
        await mailer.send({ to: m.to, subject: m.subject, text: m.text, html: m.html, from, ...(config.replyTo ? { replyTo: config.replyTo } : {}), idempotencyKey: m.idempotencyKey });
        done.set(m.idempotencyKey, now());
        return { status: 'sent', attempts };
      } catch (err) {
        const e = err instanceof MailError ? err : null;
        const status = e?.providerStatus;
        if (e?.code === 'not_configured') return { status: 'not_configured' };
        if (e?.code === 'invalid_message') return { status: 'invalid', reason: 'key' };
        // 409: Resend already has this key (same message in flight, or the key was used with a different body). Retrying cannot help and must not resend.
        if (e?.code === 'provider_rejected' && status === 409) { done.set(m.idempotencyKey, now()); log.warn({ status }, 'alex email: key already used'); return { status: 'duplicate' }; }
        const temporary = !e || e.code === 'provider_unreachable' || status === 429 || (status !== undefined && status >= 500);
        const code = !e || e.code === 'provider_unreachable' ? 'provider_unreachable' as const : status === 429 ? 'rate_limited' as const : (status !== undefined && status >= 500) ? 'provider_unavailable' as const : 'provider_rejected' as const;
        if (!temporary || attempts >= config.maxAttempts) {
          log.warn({ code, attempts }, 'alex email: not sent');
          return { status: 'failed', attempts, code, retryable: temporary };
        }
        await sleep(Math.min(500 * 2 ** (attempts - 1), 4000));
      }
    }
  }

  return {
    configured: true,
    async send(m) {
      if (typeof m.idempotencyKey !== 'string' || !KEY_RE.test(m.idempotencyKey)) return { status: 'invalid', reason: 'key' };
      if (typeof m.to !== 'string' || !EMAIL_RE.test(m.to)) return { status: 'invalid', reason: 'recipient' };
      if (typeof m.subject !== 'string' || m.subject.trim() === '' || m.subject.length > 200 || /[\r\n\0]/.test(m.subject)) return { status: 'invalid', reason: 'subject' };
      if (typeof m.text !== 'string' || typeof m.html !== 'string' || (m.text === '' && m.html === '') || m.text.length > 100_000 || m.html.length > 200_000) return { status: 'invalid', reason: 'body' };
      prune();
      if (done.has(m.idempotencyKey)) return { status: 'duplicate' };
      const running = inflight.get(m.idempotencyKey);
      if (running) { await running.catch(() => undefined); return { status: 'duplicate' }; }
      const p = attemptSend(m).finally(() => { inflight.delete(m.idempotencyKey); });
      inflight.set(m.idempotencyKey, p);
      return p;
    },
  };
}
