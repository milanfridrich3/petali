# Alex, the Petali assistant (Petali 1.7.0)

Alex is a real agent inside Petali Desktop: he understands natural language, reads real information about the app and the computer through tools, proposes changes, and changes settings only after the user presses **Confirm** in a native dialog. He then reads the real state back and reports what actually happened. Cloudflare Workers AI is the language model; **Alex Core** is a deterministic fallback that needs no AI.

Status legend: **[local]** implemented and tested locally (real PostgreSQL, the real desktop window in jsdom), **[mock]** tested against a stand-in of an external service, **[real]** tested against the real external service, **[you]** needs your configuration, **[deploy]** needs a production deployment. **Nothing in this document is [real]: no real Cloudflare or Resend call was made** (no credentials were available). The first real test is `npm run alex:ai-check` after you configure Cloudflare.

## 1. Architecture

```
Petali Desktop (window)  ->  Petali Desktop (main process)  ->  Petali backend  ->  Cloudflare Workers AI
  conversation UI            read tools, native dialog,          auth, limits,        language model:
  (alex-ui.js)               change tools (alex-tools.js,        conversations,       understands, picks tools
                             alex-manager.js)                    proposals, Core,     (never executes anything)
                                                                 Resend (email)
```

One user message, step by step:

1. The window sends the text to the main process; the main process sends it to `POST /v1/alex/conversations/:id/messages` with a **small context** (language, edition, version, theme mode, optional screen name; no name, email or ids).
2. The backend chooses the mode (section 2), builds a short prompt (identity and rules plus only the knowledge entries relevant to this message), and asks Cloudflare with the tool definitions.
3. The model answers with text and/or **tool calls**. The backend validates every call against the catalog (strict schema and semantic rules); unknown tools and extra arguments are dropped.
4. **Read tools** (settings, hardware snapshot, Petali's own memory use, dashboard layout, diagnostics, program list, navigation): the backend returns `pending: tool_requests`; the main process validates them again, runs them on the user's own computer and posts the results (`/tool-results`); the backend continues the loop (at most `ALEX_MAX_TOOL_ROUNDS`). Reading the **program list** is sensitive and needs its own native dialog.
5. **Change tools**: the backend stores a **proposal** (all changes of the answer combined, up to 5 operations, with a SHA-256 over the canonical operations and an expiry) and returns `pending: proposal`.
6. The main process re-validates the proposal, checks the hash, refuses protected tools for child and minor accounts, then shows the **native confirmation dialog** (text built locally from the validated arguments, never from model text). Cancel is the default button.
7. **Confirm** -> `POST /v1/alex/proposals/:id/decision` records the approval exactly once. The main process executes exactly the approved operations through its allowlisted tools, **reads the state back** and reports `{ok, verified}` per operation (`/proposals/:id/result`). **Cancel** executes nothing.
8. The message afterwards ("Done and verified: ...", "Applied, but the result could not be verified: ...", "Did not work: ...; your other settings were left as they were") is written by the server from the reported results. The model's opinion is never used to say that something succeeded.

### Security properties (each has tests)

- The model can only name tools from `tool-catalog.json`. There is no tool that confirms, executes code, runs commands, reads files, runs SQL, or touches Petali Family rules or parental controls.
- The model cannot approve: approval is a separate endpoint that needs the signed-in person's session (held by the desktop main process), and the desktop executes only after the native dialog returned Confirm.
- Exactly once: a proposal moves `pending -> approved` in one atomic update; replays, cancel-after-confirm, a second result, a wrong hash, a changed proposal and an expired proposal are rejected (409 / 410). The server re-checks the account's permissions again at the moment of approval.
- The desktop never trusts the server: it recomputes the hash, re-validates the arguments, refuses a different set of operations on confirm, and ignores anything that was not displayed.
- Protected settings: for child and minor accounts `set_startup`, `set_app_tracking` and `set_notifications` are refused on the server **and** on the desktop. Child accounts never use the AI. Alex has no tool for Family rules at all.
- Ownership: every conversation, message and proposal belongs to one account (`ON DELETE CASCADE` on account deletion); other accounts get 404. Tool messages are internal and never returned.
- Credentials stay on the backend; the desktop sources contain no Cloudflare or Resend value (a test checks). Logs contain no message text, recipients, keys or tokens (a test checks).

## 2. Modes

| | AI mode | Core mode |
|---|---|---|
| Needs | `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, daily limit left | nothing |
| Understanding | free-form natural language by the model | curated knowledge base, bilingual keyword matching |
| Tools | all 17 | none of the change tools; for hardware questions it asks the desktop to **read** real values and prints only what was measured |
| Actions | proposals and confirmation | never changes anything; says where the setting is and offers an "Open ..." button |

Switching is automatic and announced in the conversation. Core is used when: Cloudflare is not configured (`not_configured`), the per-account daily limit is used up (`daily_limit`, `ALEX_DAILY_AI_LIMIT`), the global daily cap is reached (`capacity`, `ALEX_GLOBAL_DAILY_AI_CALLS`), Cloudflare reports its daily allocation is gone (`provider_quota`: Core for the rest of the UTC day), a provider error or timeout (`provider_error`: the next message tries the AI again), or the account is a child account. The window shows an AI / Core badge and "Today: used / limit". Limits are enforced on the server with atomic counters (`alex_usage`); a turn counts once however many tool rounds it needs.

## 3. Tools

| Tool | Kind | Confirmation | Runs on | Notes |
|---|---|---|---|---|
| `get_app_info` | read | none | desktop | version, edition, limited monitoring |
| `get_settings` | read | none | desktop | language, theme and schedule, animations, display preferences, notification switches, start with Windows, app tracking |
| `get_system_snapshot` | read | none | desktop | CPU load, RAM, GPU/CPU temperature, storage, fan, OS; unavailable values are `null` and listed; reuses the latest sensor sample (no extra query, no new process) |
| `get_petali_resource_usage` | read | none | desktop | Petali's own memory and CPU (`app.getAppMetrics`) |
| `get_dashboard_layout` | read | none | desktop | widget ids, types, names, addable types |
| `get_diagnostics` | read | none | desktop | edition, unavailable sensors and reasons, update status, tracking state, signed-in flag; no personal data |
| `get_top_processes` | read | **sensitive: its own dialog** | desktop | program names and CPU/RAM only, 1-8 entries |
| `navigate_to` | read | none | desktop | opens settings, statistics or account sections; changes only what is shown |
| `set_theme` | change | native dialog | desktop | auto (with night start/end), day, night |
| `set_language` | change | native dialog | desktop | cs, en |
| `set_effects` | change | native dialog | desktop | animations on/off |
| `set_display_preferences` | change | native dialog | desktop | temperature unit, network unit, daily goal 2-24 h, apps listed 3/5/8 |
| `set_notifications` | change | native dialog | desktop | master switch and the 8 types; **protected for child/minor accounts** |
| `set_startup` | change | native dialog | desktop | start with Windows; **protected** |
| `set_app_tracking` | change | native dialog | desktop | **protected** |
| `set_dashboard_widgets` | change | native dialog | desktop | remove by id, add by type |
| `email_conversation_summary` | external | native dialog | **server** | emails the conversation to the account's own verified address through Resend, once (idempotency key = proposal id), at most `ALEX_EMAILS_PER_DAY` |

Not supported on purpose (no real implementation exists, so Alex says so): switching Full/Lite (separate installers), changing the plant name, anything about Family rules, installing updates, files, commands. When asked, Alex explains and, where useful, opens the right screen.

## 4. API (all under `/v1/alex`; signed in, email verified, consent cleared)

| Method and path | Purpose |
|---|---|
| `GET /status` | `{mode, reason, aiConfigured, usage:{dailyLimit, used, remaining, resetsAt}, limits}` |
| `POST /conversations`, `GET /conversations` | create, list (only conversations that have messages) |
| `GET /conversations/:id`, `DELETE /conversations/:id` | history including a pending request, delete everything of that conversation |
| `POST /conversations/:id/messages` | `{clientMessageId, text, context}` -> turn result. The same `clientMessageId` is answered from storage and never processed twice |
| `POST /conversations/:id/tool-results` | results of the read tools Alex asked for |
| `POST /proposals/:id/decision` | `{decision: confirm or cancel, argsHash, lang}` |
| `POST /proposals/:id/result` | `{results:[{opId, ok, verified, code}], lang}` |

Turn result: `{conversationId, messages[], mode, modeReason, pending: null | tool_requests | proposal, usage}`. Errors use the usual `{error:{code,message}}`: `alex_busy` 409, `message_length` 400, `proposal_changed` / `proposal_not_pending` 409, `proposal_expired` 410, `action_not_allowed` 403, 429 for rate limits. One request per conversation runs at a time (a 90 second lease). Rate limits: `RATE_LIMIT_ALEX_MAX`, `RATE_LIMIT_ALEX_MESSAGE_MAX`.

## 5. Database migration 0009 [deploy; needs your approval]

`src/db/migrations/0009_alex.sql` is additive: four new tables (`alex_conversations`, `alex_messages`, `alex_proposals`, `alex_usage`); nothing of versions 1-8 is touched. Steps: create a Neon branch or backup, run `npm run migrate` against the Neon database (it applies 0008 first if that is still pending), check `npm run migrate:status` shows version 9, then deploy the backend. Rollback (destroys all Alex conversations): `db-rollback/0009_rollback.sql`, then deploy the previous backend. Retention: conversations stay until the user deletes them or the account is deleted (cascade); nothing is deleted automatically. Tested on real PostgreSQL 16 [local]: constraints, cascade, rollback and re-apply (`test/alex-migration.test.ts`).

## 6. Cloudflare Workers AI setup [you]

1. Cloudflare dashboard -> **AI -> Workers AI**. Your **Account ID** is a 32-character hex string (shown on the Workers AI page and in the dashboard). That is `CLOUDFLARE_ACCOUNT_ID`.
2. On the same page choose **Use REST API -> Create a Workers AI API token** (Cloudflare provides a template with the Workers AI permission for your account). Copy the token once. That is `CLOUDFLARE_API_TOKEN`. Give it only the Workers AI permission.
3. Model: the default `@cf/meta/llama-3.3-70b-instruct-fp8-fast` supports function calling (Cloudflare model catalog, checked December 2026). Change it with `ALEX_AI_MODEL` to any Workers AI model that supports function calling. Cloudflare has announced that some models require the Workers Paid plan: if a model reports a billing error, choose another one. **Nothing here buys or upgrades anything.**
4. Free allocation: Workers AI includes a free daily allocation (10,000 Neurons per day for the whole account at the time of writing; confirm on Cloudflare's pricing page). When it is used up Cloudflare answers with error 3036 and Alex switches to Core until the next UTC day. `ALEX_GLOBAL_DAILY_AI_CALLS` (default 400) keeps Petali from reaching it unnoticed and `ALEX_DAILY_AI_LIMIT` (default 25 turns per account) shares it fairly. Tune both after you see real usage.
5. On Render add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (and optionally `ALEX_AI_MODEL`) as environment variables, then redeploy. No desktop or web change is needed.
6. Verify: in a Render shell (or on your computer with the same variables) run `npm run alex:ai-check`. It sends two tiny requests and prints "Text answer: OK" and "Tool calling: OK". Then open Petali Desktop, sign in, press the fox button: the badge must say **AI**, not Core.

## 7. Resend setup [you]

Alex's own email feature is the **conversation summary** the user asks for (`email_conversation_summary`). It goes only to the account's own verified address, only after the native confirmation, once per proposal (idempotency key), limited per day, from `ALEX_EMAIL_FROM`. Basic conversations never depend on email. The domain, DNS records, API key and Resend-side verification steps are in `PETALI-EMAIL.md`. In short:

1. Resend: add the domain `alex.lives-in-the.cloud`, add the DNS records Resend shows (you must control DNS for that name), wait for `verified`. Read-only check: `npm run alex:dns-check -- alex.lives-in-the.cloud`.
2. Create a Resend API key with Sending access for that domain. Render variables: `EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `EMAIL_FROM`, `ALEX_EMAIL_DOMAIN`, `ALEX_EMAIL_FROM=Petali Alex <noreply@alex.lives-in-the.cloud>` (optional) (choose the name), optional `ALEX_EMAIL_REPLY_TO`.
3. Verify: sign in with an account whose email is verified, ask Alex "email me this conversation", press Confirm. The mail must arrive and Alex answers "Done: I sent the summary to j***@...". Without the Resend settings Alex says honestly that email is not set up.

## 8. Environment variables (backend only)

Existing and unchanged: `DATABASE_URL`, `JWT_ACCESS_SECRET`, `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `EMAIL_API_URL`, `EMAIL_TIMEOUT_MS`, `EMAIL_VERIFY_*`, `ALEX_EMAIL_DOMAIN`, `ALEX_EMAIL_FROM`, `ALEX_EMAIL_REPLY_TO`, `ALEX_EMAIL_MAX_ATTEMPTS` (see `.env.example`).

| Variable | Default | Purpose |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | none | Cloudflare account id (32 hex). With the token it switches the AI on |
| `CLOUDFLARE_API_TOKEN` | none | Workers AI token (secret) |
| `ALEX_AI_MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Workers AI model id with function calling |
| `ALEX_AI_API_URL` | `https://api.cloudflare.com/client/v4` | tests point it at a stand-in |
| `ALEX_AI_TIMEOUT_MS` | 25000 | one provider request; one retry only for network, 5xx and per-minute rate limits |
| `ALEX_AI_MAX_OUTPUT_TOKENS` | 700 | answer length cap |
| `ALEX_DAILY_NEURONS_LIMIT` | 1500 | Workers AI Neurons per account per UTC day (0 = Core only); **replaces** `ALEX_DAILY_AI_LIMIT` (answers), which is no longer read |
| `ALEX_GLOBAL_DAILY_NEURONS` | 9000 | Neurons per UTC day for all accounts together (Cloudflare's free allocation is 10,000/day for the whole account) |
| `ALEX_AI_NEURONS_PER_M_INPUT` / `_OUTPUT` | from the verified table | Neurons per million tokens; required (both) only for a model that is not in `modules/alex/neurons.ts` |
| `ALEX_GLOBAL_DAILY_AI_CALLS` | 400 | provider calls per UTC day, all accounts |
| `ALEX_MAX_MESSAGE_CHARS` | 1000 | message size |
| `ALEX_MAX_TOOL_ROUNDS` | 4 | read-tool rounds per message |
| `ALEX_PROPOSAL_TTL_SECONDS` | 300 | how long a proposed change stays confirmable |
| `ALEX_EMAILS_PER_DAY` | 5 | conversation summaries per account per day |
| `RATE_LIMIT_ALEX_MAX` | 120 | Alex requests per IP per 15 minutes |
| `RATE_LIMIT_ALEX_MESSAGE_MAX` | 40 | messages per IP per 15 minutes |

## 9. Privacy: what leaves the computer

In AI mode Cloudflare receives the user's message, the last up to 14 messages of that conversation (each cut to 1,800 characters), a short system prompt with the app version, edition, language and theme mode, the few knowledge entries relevant to the message, and the **results of the tools the model asked for** (for example hardware values; the program list only after the user allowed it). It receives no name, email, account id, device name or Family data. The backend stores the conversation (that is the history feature) and nothing else about the request; logs hold only codes and counts. **The Privacy Policy and Terms do not describe this yet** (see `legal/OWNER-REVIEW.md`). This must be done before the AI is switched on for users.

## 10. Limits and open decisions

- **Real AI behaviour is untested.** The tool-calling loop, prompts and fallbacks are tested against a stand-in that speaks Cloudflare's format. How well the default model understands users, picks tools and writes Czech must be checked by hand after you configure it. If it is weak, change `ALEX_AI_MODEL` (no code change) or tune `src/modules/alex/prompt.ts`.
- No streaming: an answer appears when complete (a loading indicator is shown). Typical turns need one or two provider calls.
- Child accounts use Core only (decision: children's messages are not sent to an external AI provider). Minors cannot change startup, tracking or notifications through Alex. Change `accountInfo` in `src/modules/alex/service.ts` if you decide otherwise.
- Core answers common questions in Czech and English and is deliberately modest. Its knowledge lives in `src/modules/alex/knowledge.ts` and must be updated when the app changes (a test checks the screens it points to).
- Alex cannot undo a change by himself; the user can ask him to change it back (another confirmation).
- A change cannot be applied while the Settings window is open (Alex says so).
- Retention: conversations stay until deleted by the user or with the account. A time-based retention rule is your decision.
- Not implemented (not requested): inbound email to Alex, bounce handling, unsolicited emails, streaming.


## Daily allowance in Neurons

**What Cloudflare exposes, and what it does not.** (Checked against the Workers AI pricing page, last updated 11 December 2026.) Neurons are the billing unit; the page lists, per model, a price per million tokens and the equivalent Neuron price. A `/ai/run` response reports **token** usage (`usage.prompt_tokens`, `usage.completion_tokens`) but **no Neuron count**. The only place that shows consumed Neurons is Cloudflare's dashboard/analytics for the **whole account** (per model), which cannot say which Petali user caused what. So a per-user Neuron figure cannot be *read* from Cloudflare.

**What Petali does instead (the smallest change that stays honest).** For every provider call the backend takes the token counts Cloudflare reports and converts them with Cloudflare's published rate of the configured model (`modules/alex/neurons.ts`; default `llama-3.3-70b-instruct-fp8-fast`: 26,668 Neurons per million input tokens, 204,805 per million output tokens). The API marks this as `estimated: true`; the window explains it in the tooltip. It is a deterministic calculation from provider-reported usage, **not** a reading of Cloudflare's own meter. It is exact for as long as the rate table matches Cloudflare's current prices; a model without a verified rate is refused at start-up unless you give both rates. If you want an independent check, compare the sum shown in `alex_usage` for the `global` scope with the Neurons shown for your account in the Cloudflare dashboard; they should agree closely (differences come from price changes and from calls that Cloudflare billed but did not report).

**How it is enforced (backend only; the window only displays).**
1. *Reserve before the call:* one transaction raises the account's counter and the global counter by the **worst case** of the call (request size at 1 token per 2 characters + the largest allowed answer) only if both stay within their limits. Parallel requests see each other's reservations, so N simultaneous messages cannot get past the limit.
2. *Settle after the call:* the reservation is replaced by the real cost calculated from the reported tokens.
3. *Failed calls:* an error that provably did not reach the model (authentication, quota, rate limit, 5xx, bad request, not configured) is **refunded in full**. A timeout or an unreadable answer may have been processed, so its reservation **stays charged**. A call whose response has no usage numbers keeps its reservation and is counted as *unmetered* (`alex_usage.ai_unmetered`); nothing is invented and nothing is given away. A call that reports 0 tokens costs 0.
4. *Core turns* (no AI) cost nothing and are never limited.
5. *Status:* `GET /v1/alex/status` returns `usage: { unit: "neurons", dailyLimit, used, remaining, percentUsed, resetsAt, resetTimezone: "UTC", estimated: true }`. When less than the worst case of the smallest possible request is left, the mode already says Core (reason `daily_limit`) instead of promising AI that cannot be delivered.
6. *Reset:* the day is the **UTC** day (the same moment at which Cloudflare resets its own allocation: 00:00 UTC). A call that ends after midnight settles on the day it was reserved on.

**Remaining limitation.** The figure is an estimate. If Cloudflare changes a model's price, update the table (or set the two rate variables) and redeploy.
