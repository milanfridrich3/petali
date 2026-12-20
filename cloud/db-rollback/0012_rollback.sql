-- Rollback of 0012_support_inbox.sql. Nothing of versions 1-11 is touched.
-- DESTROYS: every stored support message and attachment (received email copies). Resend keeps its own copy of received email in its dashboard.
BEGIN;
DROP TABLE IF EXISTS support_attachments;
DROP TABLE IF EXISTS support_messages;
DELETE FROM schema_migrations WHERE version = 12;
COMMIT;
