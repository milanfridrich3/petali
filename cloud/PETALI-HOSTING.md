# Backend hosting: preparation for always-on operation (Petali 1.7.0 Phase 2)

Nothing was purchased, upgraded or changed. This describes what the code now does about a backend that sleeps, and what *you* would have to do to make it always-on.

## What the application now does (code, already in this repository)

- **Desktop client** (`app/account-client.js`): the first request after a quiet period (5 minutes by default) waits up to 45 seconds instead of 10, so a Render free instance that is waking up is not given up on; later attempts wait a little longer each time.
- **Bounded retries** (3 attempts, exponential backoff 1 s, 2 s, 4 s with jitter, never longer than 100 s in total) for requests that are safe to repeat: reads, device registration, sync push (the server answers a repeat with "unchanged"), and a token refresh that carries a proposed next token. Sign-in, registration, account deletion, invitations and consent approval are sent **exactly once**.
- `502`, `503`, `504`, timeouts and connection failures are temporary; `429` with a short Retry-After is waited for. A slow or unavailable server is never reported as a wrong password or an ended session.
- **Backend** (`cloud/src/http/middleware.ts`): a database that is waking up (for example a suspended serverless Postgres) or unreachable returns `503 database_unavailable` with `Retry-After: 5` instead of a generic 500; the pool waits up to 10 s for a connection (was 5 s).
- The desktop keeps recording and queues sync work locally while the backend is away (existing sync queue); the backend state is available as `client.getBackendState()` ("ok", "waking", "unavailable"); it is not yet shown in the window.

**These changes make the application tolerate a sleeping server. They do not make the server always-on.**

## What an always-on server needs (owner actions, not done)

1. **Render:** a web service on a free instance spins down after a period without traffic and takes a while to start again. An always-on service needs a paid instance type for the web service (Render's current pricing page lists the instance types and their monthly price; this document does not quote a price because it could not be verified from here). In the Render dashboard: the service, Settings, Instance Type.
2. **Neon (database):** a free project suspends its compute after inactivity and resumes on the next connection (a few seconds, covered by the 10 s connect wait above). Keeping it always on is a setting of the Neon plan (Settings, Compute, auto-suspend). Check the current plan limits on Neon's pricing page.
3. **Health checks:** Render's health check path is `/health` (no database, always cheap). Do not point an external pinger at the service to fake "always on": it only hides the cold start while the instance is awake and is not a substitute for the paid setting.
4. **Environment variables for the new code:** `AGE_CONSENT_AGE` (default 15), `AGE_ADULT_AGE` (default 18), `PARENTAL_CONSENT_REQUEST_TTL_DAYS` (default 7), `PARENTAL_CONSENT_VALIDITY_DAYS` (default 0, no expiry). Set on the Render service, Environment. None is a secret; none is required.

## Deploying migration 0008 (important: deploying IS migrating)

`src/server.ts` runs `migrateUp` **before it accepts traffic**, so the first start of the new backend on Render applies `0008_age_and_parental_consent.sql` to the Neon database automatically (advisory-locked, in one transaction, safe with several instances). There is no separate step to forget, and also no way to deploy this version "without migrating". Nothing has been deployed or migrated by this work.

Order, when you decide to go live:

1. In Neon create a restore point or branch of the production database (Neon console, Branches / Backup & Restore; check the plan's retention window).
2. Deploy the new backend on Render. On start it applies 0008 and logs `database ready` with `schemaVersion: 8`. If the migration fails the service does not start (the old instance keeps running on Render until the new one is healthy).
3. Check `GET /v1/ready`: `"schemaVersion": 8`.
4. Only then publish the new desktop build and the web files.

What was verified (`test/phase2-migration.test.ts`, real PostgreSQL 16): 0008 on a populated version-7 database changes no existing row or column; existing accounts get `date_of_birth = NULL`, `dob_required = false`; the new constraints work; re-running does nothing; the rollback script restores the version-7 shape and 0008 can be applied again. Compatibility: the previous backend code keeps working against a migrated database (the change is additive; its inserts get the column defaults), so a Render rollback to the old code needs no database rollback. Not tested here: Neon itself (only PostgreSQL 16 locally).

Rollback of the database (only if really needed, destroys every stored date of birth and consent record): run `cloud/db-rollback/0008_rollback.sql` against the database (psql), after the old backend is running.


## Alex and Resend (1.7.0)

Optional `ALEX_EMAIL_*` variables and the Resend/DNS setup for the planned assistant Alex are described in `PETALI-ALEX-EMAIL.md`. They need no migration and are not required to run the backend.
