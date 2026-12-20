# Petali email: senders, Resend set-up, delivery and the messages Petali sends

Email is sent by the backend only, through the Resend HTTPS API (`src/lib/mailer.ts`). The API key is read by the backend alone; the desktop app, the website and every response never contain it.

## 1. Addresses and senders

| Purpose | Address | Set by |
|---|---|---|
| Automated and transactional mail (verification, sign-in codes, security notices, account deletion, family invitations, newsletter) | `Petali <noreply@alex.lives-in-the.cloud>` | `EMAIL_FROM`, or derived from `ALEX_EMAIL_DOMAIN` when unset |
| Alex's messages (the conversation summary a user asks for) | `Petali Alex <noreply@alex.lives-in-the.cloud>` | `ALEX_EMAIL_FROM`, derived from the domain when unset; any local part other than `noreply@` is sent as `noreply@`, and `ALEX_EMAIL_REPLY_TO` on the domain is sent as `support@` |
| Support (people write here; the owner replies as `Petali Support <support@...>`) | `support@alex.lives-in-the.cloud` | `SUPPORT_ADDRESS`, default `support@<ALEX_EMAIL_DOMAIN>` |

The domain is `alex.lives-in-the.cloud` and appears nowhere in the code: it comes only from `ALEX_EMAIL_DOMAIN`, which must be exactly the domain Resend shows as **Verified**. No private mailbox is published anywhere; the owner's mailbox is the secret variable `SUPPORT_NOTIFY_TO`. The inbox for incoming support mail is described in `PETALI-SUPPORT.md`, the feedback form in `PETALI-FEEDBACK.md`, the newsletter in `PETALI-NEWSLETTER.md`.

## 2. Resend and DNS set-up (owner actions)

1. Resend -> Domains -> Add Domain `alex.lives-in-the.cloud` (a subdomain is recommended); choose the region closest to the recipients.
2. Copy the records from the domain's **Records** tab exactly: **DKIM** (TXT at `resend._domainkey.<domain>`), **SPF / Return-Path** (TXT and MX at `send.<domain>`, or CNAME records on newer domains), and a **DMARC** TXT at `_dmarc.<domain>` (recommended, for example `v=DMARC1; p=none;`). To receive mail (support inbox) enable **Receiving** for the domain and add the MX record Resend shows. Some DNS panels add the domain automatically: enter only the host part. Do not proxy CNAME records.
3. Click Verify; the status must be `verified` (`partially_failed` means sending or receiving is incomplete).
4. Create a Resend API key (Sending access is enough for sending; reading received mail for the support inbox may need full access) and store it only as the Render secret `EMAIL_API_KEY`.
5. Set the variables below on Render, redeploy, then run `npm run email:check -- --to you@example.com` (see section 3).

Read-only DNS lookups from your own computer: `npm run alex:dns-check -- alex.lives-in-the.cloud` (reports which record kinds are present; the Resend dashboard is authoritative).

## 3. Variables (Render, backend only)

| Variable | Purpose |
|---|---|
| `EMAIL_PROVIDER` | `resend` or `none` (default; nothing is sent and the API says so) |
| `EMAIL_API_KEY` | Resend API key (secret) |
| `EMAIL_FROM` | sender of Petali's own emails; default `Petali <noreply@ALEX_EMAIL_DOMAIN>` |
| `EMAIL_REPLY_TO` | optional reply address for Petali's own emails |
| `EMAIL_TIMEOUT_MS` | provider timeout, default 8000 |
| `EMAIL_VERIFY_BASE_URL`, `EMAIL_VERIFY_TTL_HOURS`, `EMAIL_VERIFICATION_ENFORCE_FROM` | verification links (see section 5) |
| `ALEX_EMAIL_DOMAIN` | the domain verified in Resend |
| `ALEX_EMAIL_FROM`, `ALEX_EMAIL_REPLY_TO`, `ALEX_EMAIL_MAX_ATTEMPTS` | Alex's sender, a mailbox someone reads for replies, tries per message (1-5, default 3). On the verified domain only `noreply@` (From) and `support@` (Reply-To) are used: any other local part is rewritten to them at start-up. A Reply-To on another domain is left as given |
| `SUPPORT_*` | support inbox; see `PETALI-SUPPORT.md` |

`EMAIL_API_URL` exists so tests can point the mailer at a local stand-in; never set it in production. Duplicate protection: one logical message is one idempotency key (sent as Resend's `Idempotency-Key`); temporary failures (network, timeout, 429, 5xx) are retried with the same key, a 409 means "already sent".

## 4. Delivery diagnosis

`npm run email:check [-- --to you@example.com] [-- --kind verification|login-code|new-login|deleted|family|newsletter]` checks the configuration, asks Resend whether the sender domain is verified, and with `--to` sends one real message through the production code path and prints Resend's exact answer. When Resend refuses a message the server logs Resend's error name and message (recipient addresses scrubbed) and a likely cause. The usual causes of silent non-delivery:

- `EMAIL_PROVIDER` is not `resend` or the key is missing.
- The sender domain is not verified (or `EMAIL_FROM` is `onboarding@resend.dev`): Resend then delivers only to the address that owns the Resend account.
- `WEB_ALLOWED_ORIGINS` (first entry) or `EMAIL_VERIFY_BASE_URL` is not the public origin of Petali ID, so the links in the emails are wrong.

**Requires external verification:** real delivery through Resend, the Resend webhook for incoming mail, and the DNS records. Tests use a Resend-shaped stand-in server (`test/phase6.test.ts`, `test/alex-mail.test.ts`, `test/support.test.ts`) and in-memory capture.

## 4. Email verification
* Sent after registration (24 h link, `EMAIL_VERIFY_TTL_HOURS`), resend with a 60 s cooldown (signed in, or from the expired link), expired and invalid links have their own messages in the app and on the website.
* What requires a verified address: two-factor authentication (the codes go there), Alex's "email me this" feature, family invitations by email, and, once `EMAIL_VERIFICATION_ENFORCE_FROM` has passed, the features behind `verification.gate` (sync, devices, family, consent approval).

## 5. Email two-factor authentication (optional, off by default)
* Settings -> account security (app and website). Turning on: password -> a code is **sent and must be typed back** (proves the mailbox works before anybody can be locked out) -> **8 one-time recovery codes** are shown once.
* At sign-in the password step returns `{ twoFactorRequired, challenge }` and creates **no session and no cookie**; `POST /v1/auth/login/verify-code` (or `/v1/web/session/login/verify-code`) creates it.
* Code: 6 random digits (`crypto.randomInt`), stored only as an HMAC; valid 10 minutes; **single use** (atomic); a challenge dies after **5 wrong guesses** (even the right code no longer works); at most **3 sends** per challenge with a 60 s cooldown, a new code replaces the old; at most **6 challenges per account per 15 minutes**; the password step keeps its own throttling. A recovery code works once and sends a notice.
* A failed delivery never signs anybody in and never reveals the code; the person can resend or use a recovery code. Turning off needs the password. Recovery codes can be regenerated with the password.
* **Independent of new-sign-in alerts** (separate switch, separate code path). Google sign-in does not ask for the email code (Google is the second factor there).
* Limitation: if the mailbox is lost **and** all recovery codes are lost, there is no self-service recovery (by design: nothing weaker than the factor itself). The operator can switch the flag off in the database (`users.two_factor_email_enabled`) after verifying the person out of band.

## 6. New sign-in notifications
* Setting `securityAlerts` ("Alerts about new sign-ins", it existed before but **sent nothing**; default **on**, a security notice and not marketing). A mail goes out when an account signs in from a browser/device it has not used before: the device is a hash of **browser family + operating system + device label** (a browser update is not a new device); the first device (registration) never mails; unverified addresses are never mailed; a mail failure never affects a sign-in.
* The email states: time (UTC), browser/device, the **shortened** network address (`203.0.113.x`), "if this was you do nothing", "if it was not you change your password and sign out other devices", a link to security settings. It says explicitly that it does **not** conclude the sign-in was an attack. **No location** is included: there is no reliable source for one in this stack (no GeoIP database); this was left out deliberately rather than guessed.

## 7. Account deletion
Order (existing): password + Petali ID confirmed -> one transaction deletes the account (cascades: sessions/refresh tokens, devices, sync, consent links, two-factor challenges and recovery codes, known devices, newsletter subscription) and keeps only pseudonymised evidence -> after the commit the confirmation email is sent (in the account's language; never blocks deletion). **New:** a subscribed account first writes an `unsubscribed` event (source `admin`) into the append-only consent log, so the evidence shows that consent ended; the event is then unlinked from the deleted user. Access tokens are dead immediately (the session row is gone).

## 8. Newsletter
Opt-in only; the registration checkbox is **unchecked by default** (never pre-selected); consent text version recorded; unsubscribe by signed link (POST, one click) or in settings; recipients are verified-email subscribers only; sent in batches by `npm run newsletter:send` (see PETALI-NEWSLETTER.md). Delivery through Resend is subject to the same verification as section 2.

## 9. Design
Every message is built by `lib/email-layout.ts` (`renderEmail`): the same brand row, card, typography, colours, spacing, call-to-action button, footer, a narrow-screen rule and a plain-text alternative made from the same blocks. Templates (`lib/email-templates.ts`): verification, sign-in code, new sign-in, two-factor on/off/recovery used, account deleted (English and Czech by the account's language), family invitation, newsletter, Alex summary. A test fails if a template stops using the layout.
