-- Petali Cloud, schema version 7: real account deletion (Petali 1.6.0 stabilization). ADDITIVE ONLY: nothing of versions 1-6 is altered.
--
-- Deleting an account is a HARD delete of the users row inside one transaction; every table that holds account data references users (directly or
-- through devices / families) with ON DELETE CASCADE, so nothing of the account is left behind. This table is the only thing that remains, and it
-- holds NO personal data:
--   petali_id_hash  SHA-256 of the Petali ID (never the ID, never the email). Lets the operator answer "was this account deleted?" when the former
--                   owner asks, without keeping any way to identify the person.
--   method          how the deletion was triggered (only 'self_service' exists today).
--   deleted_at      when it happened.
-- Rows are purged after 12 months by the maintenance job (see src/db/maintenance.ts and PETALI-ACCOUNT-DELETION.md).
CREATE TABLE account_deletions (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  petali_id_hash  text        NOT NULL,
  method          text        NOT NULL,
  deleted_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_deletions_method CHECK (method IN ('self_service')),
  CONSTRAINT account_deletions_hash_shape CHECK (petali_id_hash ~ '^[0-9a-f]{64}$')
);
CREATE INDEX account_deletions_deleted_at_idx ON account_deletions (deleted_at);
CREATE INDEX account_deletions_hash_idx ON account_deletions (petali_id_hash);
