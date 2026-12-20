-- Rollback of 0011_security_email_neurons.sql. Nothing of versions 1-10 is touched.
-- DESTROYS: two-factor settings and recovery codes, known-device records, pending sign-in challenges, Neurons counters. Accounts stay; two-factor turns off.
BEGIN;
ALTER TABLE alex_usage DROP CONSTRAINT IF EXISTS alex_usage_neurons_nonneg;
ALTER TABLE alex_usage DROP COLUMN IF EXISTS ai_unmetered;
ALTER TABLE alex_usage DROP COLUMN IF EXISTS neurons_milli;
DROP TABLE IF EXISTS login_devices;
DROP TABLE IF EXISTS two_factor_recovery_codes;
DROP TABLE IF EXISTS login_challenges;
ALTER TABLE users DROP COLUMN IF EXISTS two_factor_enabled_at;
ALTER TABLE users DROP COLUMN IF EXISTS two_factor_email_enabled;
DELETE FROM schema_migrations WHERE version = 11;
COMMIT;
