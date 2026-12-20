-- Petali Cloud, schema version 10: Petali Newsletter (opt-in, evidence of consent, one-click unsubscribe).
-- ADDITIVE ONLY: three new tables, nothing of versions 1-9 is altered or dropped. Rollback: db-rollback/0010_rollback.sql (drops only these tables).
--
--   newsletter_subscriptions  the CURRENT state, one row per account that ever chose. status 'subscribed' | 'unsubscribed'. A missing row means "never chose" and
--                             is treated exactly like 'unsubscribed': nobody is subscribed by default. The unsubscribe link token is NOT stored: it is derived
--                             from the account id with an HMAC key that only the server has (see modules/newsletter/service.ts), so it cannot be guessed or forged.
--                             ON DELETE CASCADE: deleting the account deletes it.
--   newsletter_events         the append-only LOG of every change (subscribed / unsubscribed), with when, from where (registration, settings, email_link,
--                             one_click) and which version of the consent wording was shown. This is the evidence of consent and of its withdrawal. When the
--                             account is deleted user_id becomes NULL and the row keeps only a keyed hash of the address, so the evidence outlives the account
--                             without keeping the address itself. Rows are never updated.
--   newsletter_campaigns / newsletter_deliveries  one row per newsletter sent and one per recipient, so a campaign can be resumed without sending twice.
-- Execution order: `npm run migrate` applies 0010 after 0009 in one transaction (only with the owner's approval on production).

CREATE TABLE newsletter_subscriptions (
  user_id                uuid        PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  status                 text        NOT NULL,
  consent_text_version   text,
  subscribed_at          timestamptz,
  unsubscribed_at        timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT newsletter_subscriptions_status CHECK (status IN ('subscribed', 'unsubscribed'))
);
CREATE INDEX newsletter_subscriptions_status_idx ON newsletter_subscriptions (status);
CREATE TRIGGER newsletter_subscriptions_touch BEFORE UPDATE ON newsletter_subscriptions FOR EACH ROW EXECUTE FUNCTION petali_touch_updated_at();

CREATE TABLE newsletter_events (
  id                   bigserial   PRIMARY KEY,
  user_id              uuid        REFERENCES users (id) ON DELETE SET NULL,
  email_hash           text        NOT NULL,
  event                text        NOT NULL,
  source               text        NOT NULL,
  consent_text_version text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT newsletter_events_event CHECK (event IN ('subscribed', 'unsubscribed')),
  CONSTRAINT newsletter_events_source CHECK (source IN ('registration', 'settings', 'email_link', 'one_click', 'admin'))
);
CREATE INDEX newsletter_events_user_idx ON newsletter_events (user_id, id);
CREATE INDEX newsletter_events_hash_idx ON newsletter_events (email_hash, id);

CREATE TABLE newsletter_campaigns (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  subject     text        NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT newsletter_campaigns_subject_len CHECK (char_length(subject) BETWEEN 1 AND 200)
);

CREATE TABLE newsletter_deliveries (
  campaign_id uuid        NOT NULL REFERENCES newsletter_campaigns (id) ON DELETE CASCADE,
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status      text        NOT NULL,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, user_id),
  CONSTRAINT newsletter_deliveries_status CHECK (status IN ('sent', 'failed', 'skipped_unsubscribed'))
);
