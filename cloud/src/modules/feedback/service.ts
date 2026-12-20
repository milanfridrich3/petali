import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../../config/env';
import { AppError, badRequest } from '../../lib/errors';
import { renderEmail, type EmailBlock } from '../../lib/email-layout';
import type { Logger } from '../../lib/logger';
import { MailError, type Mailer } from '../../lib/mailer';

// Public feedback (1.7.0 feedback system). One job: take what a person typed into the feedback form (website, Petali ID, Windows app) and mail it to the owner's
// PRIVATE notification mailbox (SUPPORT_NOTIFY_TO) through the SAME Resend account and sender as every other automatic Petali email. Nothing is stored in the
// database and nothing is sent back to the person.
//
// Rules (each has a test in test/feedback.test.ts):
//   * No sign-in. Everything is therefore validated: strict schema (unknown keys are an error), bounded sizes, control and direction-override characters removed,
//     the optional email address checked and used ONLY as Reply-To (never as sender or recipient), every value escaped by the shared email layout.
//   * Spam: a hidden "website" field that only a bot fills, a minimum time between showing and sending the form, at most MAX_LINKS links, identical messages are sent
//     once, a per-IP limit (routes.ts) and a limit for everybody together (FEEDBACK_MAX_PER_HOUR). A bot that trips the first two is answered exactly like a person
//     (200 "sent"), so it learns nothing; a human who pastes too many links is told so (422).
//   * Honest failures: when Resend is not configured, unreachable or refuses the message, the answer is 503 and the form keeps the text so the person can try again.
//     "sent" is returned only after the provider accepted the message. The answer never contains a provider message, an address, a key or a stack.
//   * Nothing sensitive in logs: no message, no email address, no recipient.
export const MIN_MESSAGE = 10; export const MAX_MESSAGE = 4000; export const MIN_FILL_MS = 2500; export const MAX_LINKS = 2;
const DEDUPE_MS = 3_600_000; const HOUR_MS = 3_600_000; const MAX_REMEMBERED = 2000;

export const FeedbackBody = z.strictObject({
  type: z.enum(['bug', 'idea', 'other']),
  message: z.string().max(20_000),
  email: z.string().max(400).optional(),
  source: z.enum(['website', 'id', 'desktop']).default('website'),
  website: z.string().max(500).optional(),                         // honeypot: invisible to people
  elapsedMs: z.number().int().min(0).max(7 * 86_400_000),          // how long the form was open, measured by the page
});
export type FeedbackInput = z.infer<typeof FeedbackBody>;
export type FeedbackResult = { status: 'sent' };
export type FeedbackService = { readonly configured: boolean; submit(input: FeedbackInput): Promise<FeedbackResult> };

const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
// Removes control characters (except new line and tab) and the invisible direction overrides that can make text look like something else.
const clean = (v: string): string => v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const oneLine = (v: string, n: number): string => v.replace(/\s+/g, ' ').trim().slice(0, n);
const LABEL = { bug: 'Bug', idea: 'Idea', other: 'Other' } as const;
const FROM_LABEL = { website: 'Website', id: 'Petali ID', desktop: 'Windows app' } as const;
export const countLinks = (m: string): number => (m.match(/(?:https?:\/\/|www\.)\S+/gi) ?? []).length;

export function createFeedbackService(deps: { config: Config; mailer: Mailer; log: Logger; now?: () => number }): FeedbackService {
  const { config, mailer, log } = deps;
  const now = deps.now ?? Date.now;
  const to = config.support.notifyTo;
  const from = config.support.notifyFrom ?? config.email.from;
  const configured = mailer.configured && !!to && !!from;
  const maxPerHour = config.support.feedbackMaxPerHour;
  const recent = new Map<string, number>();                         // message fingerprint -> time it was accepted
  const sentAt: number[] = [];                                       // times of accepted emails (last hour)
  const inflight = new Map<string, Promise<FeedbackResult>>();

  const prune = () => {
    const t = now();
    for (const [k, at] of recent) if (t - at > DEDUPE_MS) recent.delete(k);
    while (recent.size > MAX_REMEMBERED) { const first = recent.keys().next().value; if (first === undefined) break; recent.delete(first); }
    while (sentAt.length && t - (sentAt[0] as number) > HOUR_MS) sentAt.shift();
  };
  const unavailable = () => new AppError(503, 'feedback_unavailable', 'Feedback cannot be sent right now. Please try again later.', { headers: { 'Retry-After': '300' } });

  async function deliver(type: FeedbackInput['type'], source: FeedbackInput['source'], message: string, email: string | null, key: string, fingerprint: string): Promise<FeedbackResult> {
    const blocks: EmailBlock[] = [
      { t: 'p', text: 'New feedback arrived through the Petali feedback form.' },
      { t: 'details', rows: [['Type', LABEL[type]], ['Sent from', FROM_LABEL[source]], ['Reply address', email ?? 'not given'], ['Received', `${new Date(now()).toISOString().replace('T', ' ').slice(0, 16)} UTC`]] },
      ...(email ? [{ t: 'warn', text: 'Reply to this email to answer the sender. The address is what the sender typed; it was not verified.' } as EmailBlock] : []),
      { t: 'p', text: `Message:\n\n${message}` },
    ];
    const r = renderEmail({ lang: 'en', brand: 'Petali Support', title: 'New feedback', preheader: `${LABEL[type]}: ${oneLine(message, 80)}`, wide: true, blocks,
      footer: ['Automatic notification for the Petali owner. It can contain a private email address: do not forward it.'] });
    try {
      await mailer.send({ to: to as string, from: from as string, subject: `[Petali Feedback] ${LABEL[type]}: ${oneLine(message, 60)}`, text: r.text, html: r.html, ...(email ? { replyTo: email } : {}), idempotencyKey: key });
    } catch (err) {
      const e = err instanceof MailError ? err : null;
      log.warn({ code: e?.code ?? 'unexpected', providerStatus: e?.providerStatus }, 'feedback email: not sent');
      throw new AppError(503, 'feedback_delivery_failed', 'Your message could not be delivered right now. Please try again in a few minutes.', { headers: { 'Retry-After': '60' } });
    }
    recent.set(fingerprint, now()); sentAt.push(now());
    log.info({ type, source, hasReplyAddress: email !== null, length: message.length }, 'feedback email: sent');
    return { status: 'sent' };
  }

  return {
    configured,
    async submit(input) {
      // 1) bots first, and silently: they get the same answer as a person.
      if ((input.website ?? '').trim() !== '' || input.elapsedMs < MIN_FILL_MS) { log.info({ reason: (input.website ?? '').trim() !== '' ? 'honeypot' : 'too_fast' }, 'feedback dropped as spam'); return { status: 'sent' }; }
      // 2) the content
      const message = clean(input.message);
      const fields: { field: string; message: string }[] = [];
      if (message.length < MIN_MESSAGE) fields.push({ field: 'message', message: `Please write at least ${MIN_MESSAGE} characters.` });
      if (message.length > MAX_MESSAGE) fields.push({ field: 'message', message: `Please keep it under ${MAX_MESSAGE} characters.` });
      let email: string | null = null;
      const rawEmail = (input.email ?? '').trim();
      if (rawEmail !== '') { const lower = rawEmail.toLowerCase(); if (lower.length > 254 || !EMAIL_RE.test(rawEmail)) fields.push({ field: 'email', message: 'Enter a valid email address or leave it empty.' }); else email = lower; }
      if (fields.length) throw badRequest('validation_failed', 'The request is not valid.', { fields });
      if (countLinks(message) > MAX_LINKS) throw new AppError(422, 'feedback_too_many_links', `Please remove some links (at most ${MAX_LINKS}) and send it again.`);
      // 3) can we deliver at all? (checked after validation so a broken request is reported as broken)
      if (!configured) throw unavailable();
      // 4) the same message again (double click, retry after a slow answer) is sent once
      const fingerprint = createHash('sha256').update(`${input.type}\n${email ?? ''}\n${message.toLowerCase()}`).digest('hex').slice(0, 40);
      prune();
      if (recent.has(fingerprint)) return { status: 'sent' };
      const running = inflight.get(fingerprint);
      if (running) return running;
      // 5) the budget for everybody together protects the owner's mailbox
      if (sentAt.length >= maxPerHour) throw new AppError(503, 'feedback_busy', 'Feedback is very busy right now. Please try again a little later.', { headers: { 'Retry-After': '900' } });
      const day = new Date(now()).toISOString().slice(0, 10).replace(/-/g, '');
      const p = deliver(input.type, input.source, message, email, `feedback/${fingerprint}/${day}`, fingerprint).finally(() => { inflight.delete(fingerprint); });
      inflight.set(fingerprint, p);
      return p;
    },
  };
}
