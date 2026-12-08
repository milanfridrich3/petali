# Alex: email and Resend (Petali 1.7.0)

## Scope of this file

Alex's email infrastructure: the Resend sender identity, duplicate protection, the DNS records and the Resend setup. The assistant itself (Cloudflare AI, tools, confirmation, conversations) is described in `PETALI-ALEX.md`. The one Alex feature that sends email today is the conversation summary the user asks for (`email_conversation_summary`); nothing is sent unprompted. The decision list below was written before the assistant existed: items 1-3 are now answered in `PETALI-ALEX.md`, items 4-9 are still open.

## What was implemented (code)

| Piece | File | What it does |
|---|---|---|
| Configuration | `src/config/env.ts` | `ALEX_EMAIL_FROM`, `ALEX_EMAIL_REPLY_TO`, `ALEX_EMAIL_DOMAIN`, `ALEX_EMAIL_MAX_ATTEMPTS`; validated at start-up (the sender must be one valid address on `ALEX_EMAIL_DOMAIN`, and `EMAIL_PROVIDER=resend` is required); all optional, unset = Alex cannot send and nothing else changes |
| Shared mailer | `src/lib/mailer.ts` | optional per-message `from`, `replyTo`, `idempotencyKey` (sent as Resend's `Idempotency-Key` header); header values with line breaks and malformed keys are refused. Existing callers (verification, deletion, family emails) are unchanged |
| Alex sending | `src/lib/alex-mail.ts` | `createAlexMailer`: Alex identity; one logical message = one idempotency key (remembered here for 24 h and at Resend for 24 h); bounded retries with the same key for temporary failures only (network, timeout, 429, 5xx); a `409` is treated as "already sent"; results instead of exceptions (`sent / duplicate / not_configured / invalid / failed`); no recipient, subject, key or API key in logs; input validation (recipient, subject, body size, key format) |
| DNS check | `src/lib/alex-dns.ts`, `scripts/alex-dns-check.ts`, `npm run alex:dns-check -- <domain>` | read-only lookups; reports which record kinds Resend documents are present; says "unknown", not "missing", when the network cannot resolve names |
| Wiring | `src/http/app.ts` | the Alex mailer is created next to the shared mailer and exposed as `app.locals.alex`; no route uses it |
| Tests | `test/alex-mail.test.ts` | 28 tests against a local stand-in for the Resend API (no real Resend call) |

Credentials stay on the server: `EMAIL_API_KEY` is read only by the backend (`src/lib/mailer.ts`); the desktop app, the web app and every response never contain it. Alex has no route, so there is no new way around authentication. Petali ID is untouched.

Not done on purpose: no database table or migration (a persistent outbox only makes sense once Alex's messages are defined; the duplicate protection above covers the 24 h window Resend guarantees), no webhook endpoint for bounces and complaints, no inbound email, no unsubscribe handling.

## Decisions that are yours (not defined anywhere in the project)

1. **What is Alex?** An in-app assistant, an email persona, a bot that answers mail, something else? Which capabilities?
2. **Which messages does Alex send, and when?** Triggers, content, languages (Czech/English), frequency. Note: a preference "security alerts" exists in the account settings but nothing sends alerts yet.
3. **Is any AI model or provider involved?** None is configured and none was added. If yes: provider, model, what data may be sent to it, and the changes this needs in the Privacy Policy and Terms.
4. **Inbound email.** Should people be able to reply to Alex? Resend receives mail only on a (sub)domain with its own MX record; the backend has no inbound handler.
5. **Consent and unsubscribing.** A requested verification email is transactional; messages Alex sends on its own are different. They need a legal basis and possibly an unsubscribe path; decide with legal advice.
6. **Sender details.** The local part of the address (`ALEX_EMAIL_FROM` in `.env.example` is only a placeholder) and a real reply mailbox.
7. **Bounces and complaints.** Whether to add Resend webhooks (`email.bounced`, `email.complained`) and a suppression list.
8. **Retention.** Whether anything about sent messages is stored (nothing is today) and for how long.
9. **Privacy Policy.** It does not describe Alex. It must be updated before Alex sends anything (see `legal/OWNER-REVIEW.md`).

## Domain, DNS and Resend: what is actually required

The intended domain is `alex.lives-in-the.cloud`. **Ownership and DNS control of this name were not verified** (the build environment cannot resolve public names, so the current DNS state is unknown). It is a subdomain of `lives-in-the.cloud`: confirm that you control the DNS zone of that name and that your DNS provider allows **TXT, MX and (if Resend shows them) CNAME records** on `alex.lives-in-the.cloud` and on `send.alex.lives-in-the.cloud`. Some free-subdomain services allow only a few record types. Nothing was purchased or changed.

Per Resend's documentation (checked December 2026):

1. In Resend: Domains -> Add Domain -> `alex.lives-in-the.cloud` (a subdomain is the recommended form) and choose the region closest to your recipients. Optionally set a custom Return-Path subdomain (default `send`).
2. Resend then shows the exact records in the domain's **Records** tab. Copy them exactly; the values differ per domain. The kinds of record:
   - **DKIM**: a TXT record at `resend._domainkey.alex.lives-in-the.cloud` (value starts `p=...`).
   - **SPF / Return-Path**: a TXT record and an MX record at `send.alex.lives-in-the.cloud` (older domains). For domains created after August 2026 Resend may show CNAME records instead; add exactly what the Records tab shows. A CNAME cannot coexist with other records on the same name.
   - **DMARC** (recommended, not required): a TXT record at `_dmarc.alex.lives-in-the.cloud`, for example a monitoring policy such as `v=DMARC1; p=none;`.
   - Only if you also want to receive mail (decision 4): Resend shows an extra MX record for the receiving (sub)domain.
3. Some DNS panels append the domain automatically: enter only the host part (`send`, `resend._domainkey`). Do not proxy CNAME records (for example Cloudflare's orange cloud).
4. Click Verify in Resend. It usually completes within minutes, at most 72 hours. The status must be `verified` (`partially_failed` means sending or receiving is incomplete).
5. Check from your own computer (read-only): `npm run alex:dns-check -- alex.lives-in-the.cloud`. It reports which record kinds are present; the authoritative status is the Resend dashboard.
6. Create a Resend API key. A key with **Sending access** limited to this domain is enough, the backend only sends. Store it only as a Render secret (`EMAIL_API_KEY`).
7. Set the variables below on Render, redeploy, and send one test message to your own address before relying on it.

Resend limits worth knowing: the API allows 5 requests per second per team by default (answered with 429, which Alex retries with backoff), and the free plan has sending quotas; check your plan in the Resend dashboard (nothing was upgraded).

## Environment variables (Render, backend only)

| Variable | Needed for | Purpose |
|---|---|---|
| `EMAIL_PROVIDER` | any email | `resend` or `none` (default). With `none` nothing is sent and the API says so |
| `EMAIL_API_KEY` | any email | Resend API key (secret). Never in the app or the website |
| `EMAIL_FROM` | any email | sender of Petali's own emails (verification etc.), on a verified domain |
| `EMAIL_REPLY_TO` | optional | reply address for Petali's own emails |
| `EMAIL_API_URL` | tests only | default `https://api.resend.com`; tests point it at a local stand-in |
| `EMAIL_TIMEOUT_MS` | optional | provider timeout, default 8000 |
| `EMAIL_VERIFY_BASE_URL`, `EMAIL_VERIFY_TTL_HOURS`, `EMAIL_VERIFICATION_ENFORCE_FROM` | verification | unchanged since 1.5 / 1.6 |
| `ALEX_EMAIL_DOMAIN` | Alex | domain verified in Resend for Alex, for example `alex.lives-in-the.cloud` |
| `ALEX_EMAIL_FROM` | Alex | Alex's sender, `Alex <local-part@alex.lives-in-the.cloud>`; must be on `ALEX_EMAIL_DOMAIN` |
| `ALEX_EMAIL_REPLY_TO` | optional | a real mailbox that someone reads |
| `ALEX_EMAIL_MAX_ATTEMPTS` | optional | tries per message for temporary failures, 1-5, default 3 |

## Owner actions that remain

Decide items 1-9 above; confirm control of the domain's DNS; add the domain in Resend and the DNS records; create the restricted API key; set the variables on Render; update the Privacy Policy; only then connect a first, defined Alex message to `app.locals.alex` (code that needs one can build a stable key with `alexIdempotencyKey(kind, entityId, occasion)`).
