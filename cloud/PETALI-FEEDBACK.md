# Petali feedback (1.7.0)

The feedback form on the website (`feedback.html`; the Windows app opens it with `?from=desktop`) sends what a person types to the **Petali Cloud**, which emails it to the
owner's **private** mailbox. There is no third-party form service, no database table and no account needed.

```
feedback.html  --POST /id/api/v1/feedback-->  Netlify proxy  -->  Petali Cloud POST /v1/feedback  --Resend-->  SUPPORT_NOTIFY_TO
```

Petali ID has no feedback form of its own (nothing to change there). The private address exists **only** in the backend environment (`SUPPORT_NOTIFY_TO`); no page, script or
response contains it (a test scans every browser-facing file and every response).

## Setup (Render environment; nothing else)

| Variable | Needed | Meaning |
|---|---|---|
| `EMAIL_PROVIDER=resend`, `EMAIL_API_KEY` | yes | the same Resend account as every other Petali email |
| `ALEX_EMAIL_DOMAIN=alex.lives-in-the.cloud` | yes | a domain that Resend shows as **Verified**; the sender is `Petali Support <noreply@alex.lives-in-the.cloud>` (override only with `SUPPORT_NOTIFY_FROM`) |
| `SUPPORT_NOTIFY_TO` | yes | the private mailbox that receives each message |
| `FEEDBACK_RATE_LIMIT_MAX` | no (5) | submissions per IP per hour |
| `FEEDBACK_MAX_PER_HOUR` | no (30) | feedback emails per hour for everybody together |

Without a provider or without `SUPPORT_NOTIFY_TO` the endpoint answers `503 feedback_unavailable` and the page tells the person to try later or write to
`support@alex.lives-in-the.cloud`. Do not enable the page's public promise before one real test message has arrived in your mailbox.

## The endpoint

`POST /v1/feedback`, JSON, no `Authorization`.

| Field | Rule |
|---|---|
| `type` | `bug`, `idea` or `other` |
| `message` | 10 to 4000 characters after cleaning (control and direction-override characters removed, line breaks normalised) |
| `email` | optional; strictly validated, at most 254 characters; used only as **Reply-To**, so replying to the notification answers the person |
| `source` | optional: `website` (default), `id`, `desktop` |
| `website` | honeypot, must stay empty |
| `elapsedMs` | how long the form was open (set by the page) |

Unknown fields are an error. Success: `200 {"status":"sent"}`, returned only after Resend accepted the message.

| Status | Code | Meaning |
|---|---|---|
| 400 | `validation_failed` | field-by-field messages in `error.details.fields` |
| 422 | `feedback_too_many_links` | more than 2 links |
| 429 | `rate_limited` | per-IP limit, `Retry-After` set |
| 503 | `feedback_unavailable` | not configured |
| 503 | `feedback_delivery_failed` | Resend unreachable or refused the message; nothing was recorded as sent, the same text can be sent again |
| 503 | `feedback_busy` | the hourly budget for everybody is used up |

Answers never contain a provider message, an address, a key or a stack trace. Logs contain no message text and no email address.

## Spam protection

A filled honeypot or a form "sent" in under 2.5 seconds is answered `200 sent` and dropped silently (a bot learns nothing). More than two links is refused with a clear
message. Identical messages are mailed once (including two at the same moment, and via an idempotency key at Resend). Per-IP and global hourly limits apply. The limits
are in memory: they reset when the backend restarts and are per instance.

## Tests

`cloud/test/feedback.test.ts` (23 tests: success and Reply-To, sanitising and escaping, invalid input, spam, both rate limits and recovery, four kinds of delivery failure,
not configured, logs, and the exact request sent to Resend) and `id-dev/test/feedback-form.test.js` (the page posts to the backend, no FormSubmit, no private address in any shipped file).
Delivery to a real mailbox was **not** tested here (no Resend account): send one message from the live feedback page and confirm it arrives at the `SUPPORT_NOTIFY_TO` mailbox.
