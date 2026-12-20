-- Petali Cloud, schema version 8: date of birth, age classification inputs and parental consent (Petali 1.7.0 Phase 2).
-- ADDITIVE ONLY: nothing of versions 1-7 is altered or dropped. Every existing account keeps working: its date_of_birth stays NULL, which the
-- server treats as "age unknown" (a legacy account) and never as "child".
--
--   users.date_of_birth    the date the person gave at registration (or later, once). NEVER shown by any API, never logged, never put in a
--                          token. The API only exposes the derived classification (accountType / ageBand).
--   users.dob_required     TRUE for accounts created without a date of birth that must give one before cloud features unlock (accounts
--                          created through Google sign-in after this migration). Existing accounts stay FALSE.
--   parental_consents      one row per consent request for a child account. status 'requested' is an UNVERIFIED request (nobody has acted
--                          on it); only 'approved' is verified parental consent, and only an approval made by a signed-in, adult,
--                          email-verified Petali ID account can produce it (see src/modules/consent/service.ts).
-- Execution order: run `npm run migrate` (it applies 0008 after 0007, inside one transaction). Rollback: db-rollback/0008_rollback.sql.

ALTER TABLE users ADD COLUMN date_of_birth date;
ALTER TABLE users ADD COLUMN dob_required boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_date_of_birth_sane CHECK (date_of_birth IS NULL OR (date_of_birth >= DATE '1900-01-01' AND date_of_birth <= CURRENT_DATE + 1));

CREATE TABLE parental_consents (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  child_user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_user_id   uuid        REFERENCES users (id) ON DELETE SET NULL,      -- the approving adult; NULL while 'requested' or after that account was deleted
  status           text        NOT NULL DEFAULT 'requested',
  code_hash        text,                                                      -- SHA-256 of the one-time approval code; the code itself is never stored
  method           text        NOT NULL DEFAULT 'parent_account',
  requested_at     timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,                                      -- end of the REQUEST: an unanswered request cannot be approved after this
  decided_at       timestamptz,
  valid_until      timestamptz,                                               -- end of an APPROVED consent, only when the operator configured a validity period
  withdrawn_at     timestamptz,
  withdrawn_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parental_consents_status CHECK (status IN ('requested', 'approved', 'rejected', 'expired', 'withdrawn')),
  CONSTRAINT parental_consents_method CHECK (method IN ('parent_account'))
);
-- At most one open or approved record per child: a new request replaces an older open one, it never stacks.
CREATE UNIQUE INDEX parental_consents_one_live_per_child ON parental_consents (child_user_id) WHERE status IN ('requested', 'approved');
CREATE UNIQUE INDEX parental_consents_code_hash_key ON parental_consents (code_hash) WHERE code_hash IS NOT NULL;
CREATE INDEX parental_consents_parent_idx ON parental_consents (parent_user_id) WHERE parent_user_id IS NOT NULL;
CREATE TRIGGER parental_consents_touch BEFORE UPDATE ON parental_consents FOR EACH ROW EXECUTE FUNCTION petali_touch_updated_at();
