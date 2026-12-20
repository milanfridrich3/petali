# Petali support inbox (1.7.0)

A simple support channel, no admin panel and no ticket system:

```
user writes to support@<domain>
  -> Resend Inbound receives it
  -> Resend POSTs a signed webhook to  https://<your API host>/v1/support/inbound/resend
  -> backend: verify signature -> store in Postgres (Neon) -> fetch the full message + attachments from Resend -> email YOU a notification
  -> you reply from PowerShell:  tools/support/Send-PetaliSupportReply.ps1
```

Code: `src/modules/support/` (signature.ts, service.ts, notification.ts, routes.ts), migration `0012_support_inbox.sql`, scripts `npm run support:retry` and
`npm run support:attachment`, PowerShell `tools/support/`. Tests: `test/support.test.ts` (32 tests, Resend replaced by a stand-in, real PostgreSQL).

## What is verified and what is not
Verified by automated tests: signature check (Svix scheme), storage, de-duplication, retries, attachment rules, notification content, configuration checks.
**Not verified (needs your Resend account):** that Resend delivers real mail to the webhook, and the exact JSON that Resend's receiving API returns. The code follows
Resend's documentation (`email.received` webhook carries metadata only; the body comes from `GET /emails/receiving/{id}`; attachments from
`GET /emails/receiving/{id}/attachments/{attachment_id}`) and reads every field defensively. Do the end-to-end test below before you announce the address.

## Set-up (your actions)
1. **Database (Neon).** Apply the migration BEFORE deploying code that has the inbox enabled: `npm run migrate` against the production `DATABASE_URL`
   (additive: two new tables; rollback in `db-rollback/0012_rollback.sql`). Ask before running it on production, as always.
2. **Resend, receiving.** Dashboard -> Domains -> your verified domain -> enable **Receiving**. Resend shows an **MX record**; add it at your DNS provider exactly as shown.
   Only one mail host can receive for a name: if the domain already receives mail somewhere else, use a subdomain for Resend. Labels in the dashboard may differ slightly.
3. **Resend, webhook.** Webhooks -> Add Webhook -> URL `https://<your Render service host>/v1/support/inbound/resend`, event **email.received**. Copy the **Signing secret** (`whsec_...`).
4. **Render environment variables** (the API service): `SUPPORT_WEBHOOK_SECRET` (the signing secret), `SUPPORT_NOTIFY_TO` (your mailbox), and either `ALEX_EMAIL_DOMAIN`
   or `SUPPORT_ADDRESS`. Optional: `SUPPORT_NOTIFY_FROM`, `SUPPORT_NOTIFY_MAX_PER_HOUR`, `SUPPORT_ATTACHMENT_MAX_BYTES`, `SUPPORT_MAX_ATTACHMENTS`
   (see `.env.example`). Recommended: `ALEX_EMAIL_REPLY_TO=support@<domain>` so people who answer an automatic email reach you. The same Resend API key is used to read
   received mail: if the backend logs show the receiving API answering 401/403, create a **full-access** key (a sending-only key may not be allowed to read).
5. Deploy, then run `npm run email:check` (shows whether the inbox is ON and which sender is used).
6. **End-to-end test:** from another mailbox write to `support@<domain>` with an attachment. Within a minute you should get `[Petali Support] <subject>` with the preview, the
   sender check line and a ready-made reply command. If nothing arrives: Resend -> Webhooks -> the endpoint shows each delivery and its HTTP status (401 = wrong
   signing secret, 404 = `SUPPORT_WEBHOOK_SECRET` missing on Render, 503 = Resend will retry).

## What the backend guarantees
- **Authentication of the webhook:** the Svix signature over the raw body, 5-minute tolerance (no replay), constant-time compare. Without the secret the route answers 404.
  Unsigned/forged requests get 401 and nothing is read or stored.
- **No duplicates:** one row per Resend email id (UNIQUE) plus a short lease per message; the notification also has an idempotency key.
- **No loss:** the row is written first from the webhook alone. A failed body fetch, attachment download or notification leaves a row that the next retry completes
  (Resend retries on 503; `npm run support:retry` finishes the rest by hand). Five attempts at most per step, then Resend is told 200 so it stops.
- **Spoofing:** the sender is only what the message claims. The notification shows SPF/DKIM/DMARC as reported by Resend and warns when they are missing or failed, and when
  Reply-To differs from From. Mail from our own addresses is ignored (no loops); automatic mail (bounces, out-of-office) is stored but not announced; more than
  `SUPPORT_NOTIFY_MAX_PER_HOUR` notifications per hour are stored and marked `suppressed`.
- **Accepted addresses:** `support@` and the Alex sender address (`noreply@`, because people reply to automatic mail). Other addresses of the domain are acknowledged and ignored.
- **Attachments:** recorded for every message; bytes stored (Postgres `bytea`) only for files up to `SUPPORT_ATTACHMENT_MAX_BYTES` whose type is not executable/macro
  (`.exe .js .ps1 .docm ...`). Names are sanitised. Nothing serves them over HTTP; read one with `npm run support:attachment -- list` / `-- get <id> [folder]`
  on a machine that can reach the database. They are untrusted files: do not open them on your normal computer if flagged RISKY.
- **Logs** contain ids and status codes only: no sender, subject, body or key.

## Operations
- Replying: `tools/support/README.md`.
- Stored messages: table `support_messages` (read with the Neon SQL editor). Bodies are never rendered by any page.
- Retention: **nothing is deleted automatically.** Decide how long to keep support mail and delete old rows by hand (`DELETE FROM support_messages WHERE received_at < now() - interval '1 year'`; attachments cascade).
- **Privacy policy:** section 9 says that mail to the support address is received through Resend, stored in the database and deleted on request, and that it is not deleted automatically. If you introduce an automatic retention period, change that sentence in both languages (`legal/`) first.


## Feedback form (1.7.0)

The public feedback page (`/feedback.html`, also opened from the Windows app) no longer uses a third-party form service. It posts to the Petali Cloud (`POST /v1/feedback`, through the site's `/id/api/*` proxy), which emails the message to `SUPPORT_NOTIFY_TO`. Setup, limits, errors and tests: **PETALI-FEEDBACK.md**.
