-- Rollback of 0009_alex.sql: removes ONLY the Alex tables (conversations, messages, proposals, usage counters). Nothing of versions 1-8 is touched.
-- DESTROYS every stored Alex conversation. Run inside a transaction, then the schema version is 8 again.
BEGIN;
DROP TABLE IF EXISTS alex_usage;
DROP TABLE IF EXISTS alex_proposals;
DROP TABLE IF EXISTS alex_messages;
DROP TABLE IF EXISTS alex_conversations;
DELETE FROM schema_migrations WHERE version = 9;
COMMIT;
