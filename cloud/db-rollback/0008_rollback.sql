-- Manual rollback of migration 0008 (Petali 1.7.0 Phase 2). NOT run automatically and NOT in src/db/migrations.
-- WARNING: this permanently deletes every stored date of birth and every parental-consent record. Take a backup first.
-- It also removes the bookkeeping row so that 0008 can be applied again later.
BEGIN;
DROP TABLE IF EXISTS parental_consents;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_date_of_birth_sane;
ALTER TABLE users DROP COLUMN IF EXISTS dob_required;
ALTER TABLE users DROP COLUMN IF EXISTS date_of_birth;
DELETE FROM schema_migrations WHERE version = 8;
COMMIT;
