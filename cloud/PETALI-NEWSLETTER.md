# Petali Newsletter (1.7.0)

Optional tips and news, about once a month. **Nobody is subscribed unless they chose it.**

## Rules the code enforces

| Rule | Where |
|---|---|
| The registration checkbox is **not pre-ticked** (a pre-ticked box is not valid consent under GDPR / Act 480/2004 Coll.). Only a ticked box sends `newsletter: true`. | `app/renderer/registration-flow.js`, both UIs |
| No row = "not subscribed". Nothing ever subscribes an account on its own. | `modules/newsletter/service.ts` |
| Every change is appended to `newsletter_events` in the **same transaction** (what, when, source `registration` / `settings` / `email_link` / `one_click`, wording version). Rows are never updated or deleted by any route. | service + migration 0010 |
| Unsubscribe is **immediate** (one statement) and needs **no sign-in**: the token in the link is the credential. | `POST /v1/newsletter/unsubscribe` |
| Tokens: `nlu_<account id>.<HMAC-SHA256>` signed with `NEWSLETTER_TOKEN_SECRET` (or `JWT_ACCESS_SECRET`), compared in constant time, nothing stored, cannot sign in, cannot be forged. | service |
| A mail scanner that merely opens the link cannot unsubscribe anyone: the page `/id/unsubscribe` POSTs, `GET` of the API does nothing. Mail clients that support RFC 8058 use `POST /v1/newsletter/unsubscribe/one-click?token=...` (header `List-Unsubscribe-Post`). | routes, `campaign.ts` |
| Sent only to `subscribed` AND email-verified AND not-pending-deletion accounts; the status is **re-read right before each message**. | `campaign.ts` |
| One message per person per campaign (primary key + idempotency key); a stopped campaign is resumed with `--resume`; only failed messages are retried. | `campaign.ts` |
| At most one campaign per `NEWSLETTER_MIN_INTERVAL_DAYS` (25) unless the operator passes `--force`. | `campaign.ts` |
| Footer (reason for receiving, sender, unsubscribe link, settings link) is added by the template; a newsletter cannot be sent without it. | `email-templates.ts` |
| Deleting the account deletes the subscription; the evidence log keeps only a keyed hash of the address and no account link. | migration 0010 |

## API

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /v1/newsletter` | session | state + `currentConsentTextVersion` |
| `PUT /v1/newsletter` `{subscribed, consentTextVersion?}` | session | the person's own choice (settings). An outdated wording version is refused (`consent_text_outdated`). |
| `GET /v1/newsletter/history` | session | the person's own change log |
| `POST /v1/newsletter/unsubscribe` `{token}` | none (rate limited) | the unsubscribe page |
| `POST /v1/newsletter/unsubscribe/one-click?token=` | none (rate limited) | RFC 8058 |
| `POST /v1/auth/register`, `POST /v1/web/session/register` | | accept optional `newsletter`, `newsletterConsentTextVersion` |

## Environment variables (Render)

| Variable | Required | Meaning |
|---|---|---|
| `NEWSLETTER_API_BASE_URL` | recommended | public URL of this API, e.g. `https://petali-v2.onrender.com`; enables the one-click header. Without it only the web link is used. |
| `NEWSLETTER_TOKEN_SECRET` | recommended | 32+ random characters; signs unsubscribe links. Default: `JWT_ACCESS_SECRET` (then rotating the JWT secret would invalidate old links, so set its own value). **Never change it after the first newsletter**, or old unsubscribe links stop working. |
| `NEWSLETTER_MIN_INTERVAL_DAYS` | no | default 25 |
| `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` ... | yes | the existing Resend settings; the sending script uses them |
| `WEB_BASE_URL` / the verify base URL | yes | already used for the verification link; the unsubscribe page is `<base>/id/unsubscribe` |

## Database migration

`src/db/migrations/0010_newsletter.sql` (additive: `newsletter_subscriptions`, `newsletter_events`, `newsletter_campaigns`, `newsletter_deliveries`). Run `npm run migrate` against a **Neon branch or backup first**, then production, only with your approval. Rollback: `db-rollback/0010_rollback.sql` (destroys the list AND the consent log: export `newsletter_events` first).

## Sending a newsletter (the owner, on purpose)

```
cd cloud
npm run newsletter:send -- --subject "Petali tips, January" --body-file ./january.txt          # dry run: counts only
npm run newsletter:send -- --subject "Petali tips, January" --body-file ./january.txt --send   # sends
npm run newsletter:send -- --subject "..." --body-file ./january.txt --send --resume <campaignId>   # continue after an interruption
```

The body is plain text; a blank line starts a new paragraph. Read the dry-run count first. Render shell or a local machine with the production environment variables works; nothing runs automatically.

## Evidence ("can you show it?")

```sql
SELECT event, source, consent_text_version, created_at FROM newsletter_events WHERE user_id = '<account id>' ORDER BY id;
```
For an account that no longer exists, look up by `email_hash` = HMAC-SHA256 of the normalised address (key `newsletter-evidence:<NEWSLETTER_TOKEN_SECRET or JWT secret>`). The wording shown for a `consent_text_version` is in git history of `renderer/registration-flow.js` and the settings views; **bump `CONSENT_TEXT_VERSION` (service.ts) and `NEWSLETTER_CONSENT_TEXT_VERSION` (registration-flow.js) together** whenever the wording changes (a test checks they are equal).

## Not done / owner decisions

- No automatic purge of old evidence (see `app/legal`/`legal/OWNER-REVIEW.md` section J).
- Not tested with the real Resend: the mailer is a stand-in. Send the first newsletter to yourself.
- No bounce/complaint handling (Resend webhooks); a hard-bounced address is not suppressed automatically.

## End-to-end behaviour
Checked against real HTTP and a real database (`test/newsletter-audit.test.ts`, plus the existing `newsletter*.test.ts`): subscribe, a repeated subscribe (one row, one consent event),
sending to confirmed addresses only, the unsubscribe link in the mail (the website page posts its token to `/v1/newsletter/unsubscribe`), the one-click header, nothing
sent to an unsubscribed person in a later campaign, re-subscribing, tampered/short/foreign tokens (all refused alike, nothing changed), and `--resume` after a failure.
- **Found and fixed:** Resend answers HTTP 429 when requests come too fast. That used to be recorded as a failed delivery. A campaign now waits 1.5 s and sends the same
  message once more (same idempotency key, so it cannot arrive twice); other failures are still recorded and retried with `--resume`.
- **By design, not a defect:** there is no confirmation (double opt-in) email: a person subscribes while signed in to their own account and the newsletter goes only to the
  account's verified address. The unsubscribe link does not expire (an old email must still work).
- **Needs your configuration to be one-click:** `NEWSLETTER_API_BASE_URL` (the public API URL) must be set on Render, otherwise only the web link is added and the
  `List-Unsubscribe-Post` header is omitted. Consider `EMAIL_REPLY_TO=support@<domain>` so replies to the newsletter reach the support inbox (PETALI-SUPPORT.md).
- Not tested here: real delivery through Resend and the website page in a browser against the live API (the page's request path is covered by the web tests).
