-- Rollback of 0010_newsletter.sql: removes ONLY the newsletter tables. Nothing of versions 1-9 is touched.
-- DESTROYS the subscription list AND the consent evidence log: export newsletter_events first if it must be kept.
BEGIN;
DROP TABLE IF EXISTS newsletter_deliveries;
DROP TABLE IF EXISTS newsletter_campaigns;
DROP TABLE IF EXISTS newsletter_events;
DROP TABLE IF EXISTS newsletter_subscriptions;
DELETE FROM schema_migrations WHERE version = 10;
COMMIT;
