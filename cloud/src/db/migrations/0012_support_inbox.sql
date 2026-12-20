-- Petali Cloud, schema version 12: support inbox (Petali 1.7.0 final improvements).
-- ADDITIVE ONLY: two new tables, nothing of versions 1-11 is altered or dropped. Rollback: db-rollback/0012_rollback.sql (drops only these tables).
-- Applied with `npm run migrate` (one transaction), only with the owner's approval on production.
--
--   support_messages     one row per email that Resend Inbound received for the support address and forwarded to the webhook. resend_email_id is UNIQUE: a webhook
--                        that Resend delivers twice (it retries, delivery is at least once) can never create a second row, a second notification or a second copy.
--                        The row is written BEFORE anything can fail afterwards, so a message is never lost because the body fetch or the notification failed:
--                          body_status    'pending' (only the webhook metadata is stored yet) | 'complete' | 'failed' (the full message could not be fetched)
--                          notify_status  'pending' | 'sent' | 'failed' | 'suppressed' (too many notifications this hour; the message is still stored)
--                        processing_until is a short lease: two deliveries of the same event at once cannot both process it.
--                        The sender fields are what the message CLAIMS (anyone can write any From); auth_summary keeps what Resend reported about SPF/DKIM/DMARC.
--                        html_body is stored for the record and is never rendered by any Petali page.
--   support_attachments  metadata for every attachment and, for safe types up to the size limit, the bytes (bytea). Nothing serves them over HTTP; they are read
--                        only with `npm run support:attachment` by someone who already has the database. status says what happened to each file.
CREATE TABLE support_messages (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  resend_email_id    text        NOT NULL,
  message_id         text,
  in_reply_to        text,
  references_header  text,
  from_address       text        NOT NULL,
  from_name          text,
  reply_to           text,
  to_addresses       text[]      NOT NULL DEFAULT '{}',
  cc_addresses       text[]      NOT NULL DEFAULT '{}',
  subject            text        NOT NULL DEFAULT '',
  text_body          text,
  html_body          text,
  body_truncated     boolean     NOT NULL DEFAULT false,
  headers            jsonb,
  auth_summary       text,
  received_at        timestamptz NOT NULL,
  body_status        text        NOT NULL DEFAULT 'pending',
  body_attempts      integer     NOT NULL DEFAULT 0,
  notify_status      text        NOT NULL DEFAULT 'pending',
  notify_attempts    integer     NOT NULL DEFAULT 0,
  notify_error       text,
  notified_at        timestamptz,
  processing_until   timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_messages_resend_email_id_key UNIQUE (resend_email_id),
  CONSTRAINT support_messages_body_status CHECK (body_status IN ('pending', 'complete', 'failed')),
  CONSTRAINT support_messages_notify_status CHECK (notify_status IN ('pending', 'sent', 'failed', 'suppressed')),
  CONSTRAINT support_messages_counters CHECK (body_attempts >= 0 AND notify_attempts >= 0)
);
CREATE INDEX support_messages_received_idx ON support_messages (received_at DESC);
CREATE INDEX support_messages_from_idx ON support_messages (lower(from_address), received_at DESC);
CREATE INDEX support_messages_notify_idx ON support_messages (notify_status) WHERE notify_status <> 'sent';
CREATE INDEX support_messages_message_id_idx ON support_messages (message_id) WHERE message_id IS NOT NULL;
CREATE TRIGGER support_messages_touch BEFORE UPDATE ON support_messages FOR EACH ROW EXECUTE FUNCTION petali_touch_updated_at();

CREATE TABLE support_attachments (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id            uuid        NOT NULL REFERENCES support_messages (id) ON DELETE CASCADE,
  resend_attachment_id  text        NOT NULL,
  filename              text        NOT NULL,
  content_type          text,
  disposition           text,
  content_id            text,
  size_bytes            integer,
  sha256                text,
  data                  bytea,
  status                text        NOT NULL,
  risky                 boolean     NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_attachments_unique UNIQUE (message_id, resend_attachment_id),
  CONSTRAINT support_attachments_status CHECK (status IN ('stored', 'too_large', 'blocked_type', 'download_failed', 'pending')),
  CONSTRAINT support_attachments_data_only_when_stored CHECK (data IS NULL OR status = 'stored')
);
CREATE INDEX support_attachments_message_idx ON support_attachments (message_id);
