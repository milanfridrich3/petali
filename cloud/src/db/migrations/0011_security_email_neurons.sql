-- Petali Cloud, schema version 11: email two-factor authentication, new-login notifications and Alex Neurons accounting (Petali 1.7.0 final corrections).
-- ADDITIVE ONLY: nothing of versions 1-10 is altered or dropped. Every existing account keeps working: two-factor is OFF for all of them.
--
--   users.two_factor_email_enabled   optional second factor: a one-time code sent to the (verified) email address at sign-in. Default FALSE.
--   login_challenges                 one row per sign-in that is waiting for its code. The code is stored only as a keyed hash; a row is single-use
--                                    (consumed_at), expires (expires_at) and counts wrong guesses (attempts) so a code cannot be brute-forced.
--   two_factor_recovery_codes        one-time recovery codes created when two-factor is switched on (hashed, shown once, each usable once).
--   login_devices                    which browser/device fingerprints an account has signed in from, to decide whether a sign-in is "new" for the
--                                    new-login email. Only a hash and the user agent text; never a location.
--   alex_usage.neurons_milli         Workers AI usage of the scope in thousandths of a Neuron (integer arithmetic, no float drift). It includes the
--                                    amount currently RESERVED by calls in flight, so parallel requests cannot overshoot the daily limit.
--   alex_usage.ai_unmetered          provider calls that returned no usage numbers (counted at their reservation, never at an invented value).
-- Rollback: db-rollback/0011_rollback.sql.

ALTER TABLE users ADD COLUMN two_factor_email_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN two_factor_enabled_at timestamptz;

CREATE TABLE login_challenges (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose      text        NOT NULL,
  code_hash    text        NOT NULL,
  attempts     integer     NOT NULL DEFAULT 0,
  sends        integer     NOT NULL DEFAULT 1,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  device_label text,
  ip_address   text,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT login_challenges_purpose CHECK (purpose IN ('login', 'enable')),
  CONSTRAINT login_challenges_attempts CHECK (attempts >= 0)
);
CREATE INDEX login_challenges_user_idx ON login_challenges (user_id, created_at DESC);
CREATE INDEX login_challenges_expiry_idx ON login_challenges (expires_at);

CREATE TABLE two_factor_recovery_codes (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash  text        NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX two_factor_recovery_codes_hash_key ON two_factor_recovery_codes (user_id, code_hash);

CREATE TABLE login_devices (
  user_id       uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  fingerprint   text        NOT NULL,
  user_agent    text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, fingerprint)
);

-- Security events for two-factor use the EXISTING types with a detail text (settings_changed / login / login_failed), so the CHECK list needs no change.

ALTER TABLE alex_usage ADD COLUMN neurons_milli bigint NOT NULL DEFAULT 0;
ALTER TABLE alex_usage ADD COLUMN ai_unmetered integer NOT NULL DEFAULT 0;
ALTER TABLE alex_usage ADD CONSTRAINT alex_usage_neurons_nonneg CHECK (neurons_milli >= 0);
