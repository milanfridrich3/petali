# Legal documents: status, verified facts and open items

The Privacy Policy and the Terms of Service (`legal/*.md`, English and Czech, published as `/privacy` and `/terms`) were written from the code, **not** from legal advice. They are drafts, they are not legally certified, and nothing here claims that every legal requirement is satisfied. The public pages show no draft banner and no review notes. They are **English only and always light**; the Czech sources (`legal/*.cs.md`) are kept for review and are not published. Nobody has reviewed the text legally: that stays a matter for sections C and H below, and the pages must not be described as reviewed or compliant until that has happened.

**The published text contains no "to confirm" marks and no placeholders.** A statement that could not be verified from the code or the infrastructure files was either rewritten to say only what is verifiable (for example "Petali's own code makes no backups") or removed. What the owner still has to find out is listed below, in sections C and H, with the reason and the place to verify each item. The page builder now **refuses** to build while a `[[CONFIRM]]` marker is left in any source, and tests fail if a placeholder, draft label or review note reaches a page.

## A. Confirmed by the owner (published)

| Item | Value |
|---|---|
| Operator | Milan Fridrich |
| Contact | support@alex.lives-in-the.cloud (the official Petali Support address) |

Used identically in both languages in: Privacy Policy section 1 (controller and privacy contact) and section 19; Terms of Service section 1 and section 14. `id-dev/test/phase1-legal.test.js` checks that the name and the address are present in all four documents, that no other email address, postal address, phone number, company ID or legal form appears in them, and that the generated pages carry no review notes.

**Deliberately not published:** postal address, company ID (IČO), phone number, legal form (private person or sole trader), country of residence, date of birth. Nothing of the kind was invented or assumed. The earlier drafts said "an individual, Czech Republic"; that was removed because it was not part of the confirmed information.

## B. Resolved from the codebase and infrastructure files (markers removed)

| Was open | Resolved as | Evidence |
|---|---|---|
| Is Cloud Sync switched on by signing in, with no opt-out? | Yes. Sync starts at sign-in and stops at sign-out; there is no separate switch. Published as fact (Privacy 7). Whether you want an opt-out is a product decision, not a legal gap. | `app/sync-engine.js` (starts `syncNow('login')` on the transition to signed-in, status `off` when not signed in) |
| Does the software send security-alert emails? | No. Only the preference is stored. Published as fact. | `cloud/src` has three mail senders only: address confirmation (`auth/verification.ts`), family invitation by email address (`family/invitations.ts`) and the account-deleted notice (`account/service.ts`); none sends alerts |
| Is email sent in production? | Depends on configuration, so the policy now says exactly that: email is sent only if the operator has set up a provider, and the apps tell the user when it is not available. No marker needed. The production setting itself is not in the repository. | `cloud/.env.example` (`EMAIL_PROVIDER` default `none`: "Nothing is sent until a provider is configured") |
| Does a "Petali Free" tier exist? Are there payments? | No tier by that name: the editions are Petali and Petali Lite. No payment, subscription, invoicing or licence-key code exists, so the claim "no account data is kept for accounting purposes" is true of the software. | `app/edition.js`, `app/EDITIONS.md`, a search of all `.js`, `.ts` and `.html` for payment and licence code |
| Licence of the code | GPL-3.0 in both repositories. The sentence about the name, logo and artwork was removed (see C, last item). | `app/LICENSE`, `landing-page-and-petali-id/LICENSE` |
| Web hosting and backend | Website and Petali ID web on Netlify; backend on Render (the site proxies `/id/api/*` to `petali-v2.onrender.com`). | `landing-page-and-petali-id/netlify.toml`, `cloud/.env.example` |
| Fonts | Website pages: Fraunces, Work Sans, JetBrains Mono. Petali ID web: Manrope, DM Mono. All are bundled and served from the site itself (`fonts/`); no font service is contacted and no page loads any external resource. | `index.html`, `support.html`, `feedback.html`, `id/index.html` |
| Cookies (one addition) | The Petali ID web session cookie is first-party, HttpOnly, SameSite=Strict, Secure in production. Sign in with Google also sets a short-lived signed HttpOnly SameSite=Lax cookie for the sign-in state; now stated. | `cloud/src/modules/web/routes.ts` |
| Support Petali page | No cookies, no backend; draws a SEPA QR code in the browser from the chosen amount and the recipient details in a static config; says "Petali cannot see whether you pay". Currently switched off (`"enabled": false`). Policy wording now matches the page and no longer says "payments are never linked to a person", which the page cannot guarantee (an ordinary bank transfer shows the payer to the recipient's bank). | `support-page.js`, `support-config.json` |
| Retention periods | Equal to the maintenance job and tested. | `cloud/src/db/maintenance.ts`, `phase1-legal.test.js` |
| What deletion erases | As described and tested. | `cloud/src/modules/account/service.ts`, `account-deletion.test.ts` |
| Feedback form recipient | Petali Cloud `POST /v1/feedback`, emailed through Resend to `SUPPORT_NOTIFY_TO` (server setting, not in any page). | `feedback.html`, `cloud/src/modules/feedback` |
| Database provider and region | **Not resolvable** from the repository; no longer named in the text (GDPR Art. 13 allows naming categories of recipients). See C. | `.env.example` shows only a generic `db-host` |
| Data protection officer | The sentence "none appointed, none required" was **removed** because it could not be verified. See D. | |

## C. Open factual questions (not published as facts; each needs information from outside the repository)

For every item: **why** the answer matters, **where** to verify it, and what the published text says **today**.

| # | Question | Why it is needed | Where to verify | Published today |
|---|---|---|---|---|
| C1 | Where is the PostgreSQL database hosted, in which region, and under what data processing agreement? | GDPR Art. 13(1)(e)-(f): recipients and international transfers; Art. 28: a processor needs a contract. | Your Neon (or other) project settings, region and the provider's DPA page; the `DATABASE_URL` host name in the Render environment. | Described as "the provider that hosts the PostgreSQL database"; no region claimed. |
| C2 | Which safeguard covers each provider that may process data outside the EEA (Render, Netlify, Resend, Google, the database host)? | Chapter V GDPR: a transfer needs an adequacy decision, standard contractual clauses or another basis, and Art. 13(1)(f) requires telling users which. | Each provider's current DPA / transfer terms; the account regions chosen at sign-up. | The rule is stated; the specific safeguards are sent to each provider's own documentation. |
| C3 | Does the database host make backups, and for how long are they kept? | Art. 13(2)(a) retention; Art. 17 (an erased account can survive in a backup until it expires). | The database provider's plan page (backup / point-in-time-recovery window) and your project settings. | "Petali Cloud's own code makes no backups. Any backup made by the database host follows that host's own settings, which are not stated here." |
| C4 | How long do Render and Netlify keep request logs? Do the logs hold IP addresses? | Art. 13(2)(a); logs are personal data. | Render service settings (log retention, log streams) and Netlify's log / analytics settings. | "Kept by the hosting providers under their own settings; Petali's code does not set these periods." |
| C5 | How long will feedback messages stay in the mailbox that receives them? | Art. 13(2)(a). | A decision of yours (for example "delete after 12 months"); then add it to the policy. | "Not stored by Petali Cloud ... No fixed deletion period is set." |
| C6 | Is email delivery switched on in production, and is the verified-email requirement enforced? | Parental consent needs an email-verified adult account, so with email off no approval can happen and every child account stays restricted (see H). | Render environment: `EMAIL_PROVIDER`, `EMAIL_FROM`, the provider key, and the email-verification enforcement variables in `cloud/.env.example`. | True either way (the apps say when email is unavailable). |
| C7 | Can the owner state a postal address or other business details (section D)? | E-Commerce / consumer-law identification duties may apply. | A lawyer; your own choice of what to publish. | Name and the support address only. |

When an item is settled: replace the sentence in the four `legal/*.md` files, run `node tools/build-legal.mjs`, run the id-dev tests, and commit the regenerated pages.

## D. Operator identification: what the law may require beyond name and email

Only the confirmed name and email are published. The following explains where more might be required. It is not a statement that the current text satisfies these rules, and it is not legal advice.

1. **GDPR Art. 13(1)(a)** requires the controller's *identity and contact details* to be given. A name and a working email are an identity and a contact. The article does not say "postal address", but whether an email-only contact is sufficient for a particular authority or situation is a legal question.
2. **E-Commerce Directive 2000/31/EC, Art. 5(1)** (in Czech law: Act No. 480/2004 Coll. on certain information society services) requires a provider of an information society service to make available the **name, the geographic address where established, an email address or other direct contact, and registration or VAT numbers if any**. This applies to services "normally provided for remuneration". Whether a free service with optional voluntary payments is in scope is a legal question. If it is, the **geographic address is required** and the current text does not give one.
3. **Czech Civil Code consumer rules** (information before distance contracts: trader identity, address, contact): relevant only if the operator acts as a *trader* (podnikatel) towards consumers. Whether that is the case is a legal question.
4. **Data protection officer (GDPR Art. 37).** Not appointing one is only correct if no Art. 37(1) case applies; large-scale regular and systematic monitoring of individuals can become relevant as the user base grows. The text makes no claim either way.

If one of these applies, the fix is one added line in Privacy section 1 and Terms section 1 (both languages). What to publish (a business or registered address, a mailbox service, a company ID) is the owner's decision and was not guessed.

## E. Found outside the legal pages (not changed, because changing it alters behaviour)

- **`feedback.html` (website and the copy in `app/`)** now posts to the Petali Cloud (`/id/api/v1/feedback`); FormSubmit and the personal address are gone from the page source. Delivery needs `SUPPORT_NOTIFY_TO` and a verified Resend domain on the server (see `cloud/PETALI-FEEDBACK.md`).
- **Website footer and `README.md`:** "© 2026 Milan Fridrich" links to a personal website (`milanfridrich.is-a.dev`). Existing, not part of this task. Keep or remove at your discretion.
- **`LICENSE` and `package.json`** carry the name only.
- **`support-config.json`**, when the Support page is enabled, publishes the recipient name and IBAN on the page by design. Make sure that is what you want before enabling it.

## F. Points for a lawyer

- **Children and Petali Family.** The age of digital consent in the Czech Republic is 15; the texts say children under 15 should use Petali ID only with a parent or guardian. Whether parental monitoring of a child's computer needs more wording (information to the child, proportionality, shared custody) is not decided by the drafts. Controller and processor roles of the parent and the operator in a family.
- **Legal bases** (Privacy 11) and whether any processing needs consent.
- **Limitation of liability** (Terms 11) against the Czech Civil Code and consumer law; liability for intent, gross negligence and harm to life or health cannot be excluded, and the draft says so.
- **Governing law and courts** (Terms 13): Czech law and courts and the Czech Trade Inspection Authority are drafting defaults. They imply a link to the Czech Republic that the confirmed operator details do not state.
- **Name, logo and artwork.** The earlier statement that they are not covered by the GPL was removed because it was your decision, not a fact. Decide whether to add a branding statement.
- **Future charging.** The Terms now say only that anything costing money would be offered separately and need agreement.
- **Cookies and local storage:** only strictly necessary storage is used (session, theme, offline cache); confirm that no consent banner is needed.
- **Czech and English texts** were written together and have not been reviewed by a legal translator; decide which prevails if they differ.
- **Voluntary payments:** whether and how received payments must be recorded or taxed is outside the software and outside this review.

## H. Age, child accounts, parental consent and enforcement: decisions and legal points

**What is implemented** (see `cloud/src/lib/age-policy.ts`, `cloud/src/modules/consent/`, migration `0008`):

- Petali ID asks for a date of birth at registration. It is validated as a real, past date, stored as a plain date, and is never returned by any API, shown in any window, written to a log or put in a token. The server returns only the derived classification.
- Classification is derived, never stored: **child** (younger than `AGE_CONSENT_AGE`, default 15) needs verified parental consent; **teen** (from 15 to 17) has no consent step and cannot administer a family; **adult** (`AGE_ADULT_AGE`, default 18) may approve a child and administer a family; an **older account without a date of birth** keeps working unchanged. A date can be given once (no editing), so the consent step cannot be dodged by changing it.
- Consent: an *unverified request* (the child's own session gets a one-time code, valid `PARENTAL_CONSENT_REQUEST_TTL_DAYS` = 7 days) unlocks nothing. *Verified consent* exists only after a signed-in Petali ID that is an adult **and** has a confirmed email approves the code. Rejected, expired (request or, if `PARENTAL_CONSENT_VALIDITY_DAYS` > 0, the approval itself) and withdrawn states are handled; withdrawal and the approving parent deleting their account lock the child's sync, computers and family at once and delete nothing.
- Enforcement: a parent sets, changes and switches off a child's limits and schedules and can mark them `enforce`; **the child does not accept anything and cannot decline, change or switch off a parent's rule** (only the parent side can). The child is notified. The child's Windows computer then shows a notice and locks the Windows session (details and limits in `app/PETALI-ENFORCEMENT.md`). Parental approval of the child's *account* (above) is a separate mechanism.

**Decisions that are yours (nothing was assumed beyond a default you can change in the Render environment):**

1. **Is a parent's account approval "reasonable efforts" under GDPR Art. 8(2)?** The software cannot prove that the approver is the parent or guardian: a date of birth is a self-declaration and no document is checked. Stronger methods (a small payment, an ID check, a video call) cost money or add personal data and were not introduced. A lawyer should say whether this method is enough for Petali's processing, and whether Art. 8 applies at all (it concerns consent as the legal basis; Privacy section 11 should be checked against that).
2. **Age thresholds.** 15 and 18 are configuration. 15 is the Czech age of digital consent according to the owner's earlier material; confirm it against Act No. 110/2019 Coll. and decide the position for users in other EU countries (it is 13 to 16 across member states).
3. **Minimum age.** There is none. Decide whether Petali should refuse registration below some age.
4. **What happens to a child's data when consent is withdrawn.** Now: the account is restricted and the data is kept until the account is deleted. Whether withdrawal should instead trigger erasure after a period is a legal and product decision.
5. **Consent lifetime.** Now: an approval lasts until withdrawn. Set `PARENTAL_CONSENT_VALIDITY_DAYS` (for example 365) to force renewals.
6. **Correcting a wrong date of birth.** Not possible through the app (by design). Decide the support procedure and how identity is checked.
7. **Enforcement and the child's rights.** Parental monitoring and locking a child's computer without the child's acceptance: proportionality, information to the child (the child is notified of every rule and sees it), shared custody, and whether a teen (15 to 17) should be able to object. By your instruction a parent's rule needs no acceptance and the child cannot refuse it; the earlier product decision "soft limits only" is therefore reversed for rules a parent marks enforced. A lawyer should look at this together with item 1.
8. **Web Petali ID** has no consent screens: approving a child is done in the desktop app. A child who registers on the web is restricted until a parent approves in the desktop app.

## I. Found in the code after the legal pages were written (the pages were NOT changed for these)

- **Update check.** The installed desktop app asks GitHub Releases (`github.com/milanfridrich3/petali`) for update information, shortly after start and every 6 hours, unless the user switches "Check for updates automatically" off. GitHub sees the PC's IP address and the app's usual request headers; Petali sends no account data or identifiers in this request. Development builds never do it. The Privacy Policy does not mention this yet: decide whether and how to add it (what is processed, GitHub as a recipient, legal basis, the off switch).
- **Alex and Resend.** The backend can be configured with an Alex sender (`ALEX_EMAIL_*`) but sends nothing on its own, and Alex's purpose, messages and any AI provider are not defined (`cloud/PETALI-ALEX.md`). Before Alex sends or processes anything, the Privacy Policy and Terms need a description of it, the legal basis, retention, and whether an unsubscribe path is needed.
- **Alex with AI (Cloudflare Workers AI).** When the AI is switched on, what the user types and the results of the tools Alex asked for (settings, hardware values, and the list of running programs only after the user allowed it) are sent to Cloudflare as a processor; conversations are stored in the Petali backend until the user deletes them or the account is deleted. The Privacy Policy and Terms must describe: the provider, what is sent and what is not (no name, email, account id), storage and deletion of conversations, that Alex is an AI and can be wrong, that changes need the user's confirmation, and that children's accounts do not use the AI (Core mode only). Decide this before the AI is enabled for users (`cloud/PETALI-ALEX.md`, section 9).
- **Alex email summary.** On request and after confirmation Alex emails the conversation to the account's own verified address through Resend. Describe it where email is described.
- **Unsigned installers.** The Windows installers are not code-signed; updates are protected by a SHA-512 checksum only (`app/UPDATES.md`). Worth stating honestly if the policy or website ever speaks about update security.

## G. What the software does not do (so the documents do not say it does)

- No self-service data export; access and portability requests are answered by email.
- No alert emails: the "security alerts" preference is stored but nothing sends alerts yet.
- No analytics, advertising or tracking service was found in the desktop app, the website or the Petali ID web app. Fonts are bundled, so a page visit discloses the visitor's IP address only to the hosting provider (Netlify).

## J. Added later (the Privacy Policy WAS changed for these)

The policy now describes the three things that the code does and the policy did not say. Please read sections 10, 18 and 19 of `privacy-policy.en.md` / `.cs.md` once as the controller.

- **Petali Newsletter (section 10).** Opt-in only; the checkbox at registration is **not pre-ticked**. A pre-ticked box is not valid consent under GDPR (Art. 4(11), Art. 7; CJEU C-673/17 Planet49) or section 7 of Act 480/2004 Coll., and the policy would then be wrong. Decide: (a) how long the consent evidence (`newsletter_events`, only a keyed hash of the address after account deletion) is kept; the policy says "as long as it may be needed to prove consent", and **no automatic purge is implemented**; (b) the sender identification in each email (name, Czech Republic, support address). Commercial communications under section 7 should also carry a valid postal or other address of the sender; the project has none by design, so confirm that the support address is enough for you.
- **Alex (section 18).** Describes Core mode and AI mode (Cloudflare Workers AI, adults only, 25 AI answers per account per day). **Do not switch the AI on in production before you have read this section and have a Cloudflare data-processing agreement in place.** Children use Core only.
- **Update checks (section 19).** GitHub receives the IP address and the Petali version/edition in the request. The installers are not code-signed (checksum only).

## K. Added in the final 1.7.0 cleanup

- **Support mail is stored.** The support inbox keeps every message sent to `support@alex.lives-in-the.cloud` (sender, subject, text, headers, attachments within limits) in the database and nothing deletes it automatically. The Privacy Policy now says so (section 9) and promises deletion on request only. **Decision for the owner:** a retention period (for example delete after a fixed time) and a routine to apply it; if one is introduced, change the sentence in both languages and the generated pages.
- **Fonts** are bundled; the Google Fonts statements were removed from both languages.
