-- Petali Cloud, schema version 9: Alex, the Petali assistant (Petali 1.7.0 Phase 3, continuation).
-- ADDITIVE ONLY: four new tables, nothing of versions 1-8 is altered or dropped. Rollback: db-rollback/0009_rollback.sql (drops only these tables).
--
--   alex_conversations  one row per conversation, owned by exactly one account. ON DELETE CASCADE: deleting the account deletes its conversations.
--                       busy_until is a short lease so two requests can never run the same conversation at once.
--   alex_messages       the stored conversation. role 'user' / 'assistant' are shown to the person; role 'tool' (results of read tools that ran on the
--                       person's own computer) is internal and never returned by the API. client_message_id makes a retried send idempotent.
--   alex_proposals      one row per proposed change. The model can only create a 'pending' row; only the signed-in person's confirmation (a separate
--                       endpoint the model cannot reach) moves it to 'approved', exactly once. args_hash binds the approval to the exact operations.
--   alex_usage          per-person and global daily counters (UTC day) for the daily AI limit. Counters only: no text.
-- Execution order: `npm run migrate` applies 0009 after 0008 in one transaction (only with the owner's approval on production).

CREATE TABLE alex_conversations (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title         text        NOT NULL DEFAULT '',
  message_count integer     NOT NULL DEFAULT 0,
  busy_until    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alex_conversations_title_len CHECK (char_length(title) <= 120)
);
CREATE INDEX alex_conversations_user_idx ON alex_conversations (user_id, updated_at DESC);

CREATE TABLE alex_messages (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   uuid        NOT NULL REFERENCES alex_conversations (id) ON DELETE CASCADE,
  seq               integer     NOT NULL,
  role              text        NOT NULL,
  content           text        NOT NULL DEFAULT '',
  client_message_id text,
  tool_calls        jsonb,
  tool_call_id      text,
  tool_name         text,
  meta              jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT alex_messages_role CHECK (role IN ('user', 'assistant', 'tool')),
  CONSTRAINT alex_messages_content_len CHECK (char_length(content) <= 20000),
  CONSTRAINT alex_messages_client_id_len CHECK (client_message_id IS NULL OR char_length(client_message_id) BETWEEN 8 AND 80)
);
CREATE UNIQUE INDEX alex_messages_seq_key ON alex_messages (conversation_id, seq);
CREATE UNIQUE INDEX alex_messages_client_id_key ON alex_messages (conversation_id, client_message_id) WHERE client_message_id IS NOT NULL;

CREATE TABLE alex_proposals (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid        NOT NULL REFERENCES alex_conversations (id) ON DELETE CASCADE,
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status          text        NOT NULL DEFAULT 'pending',
  operations      jsonb       NOT NULL,
  args_hash       text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  decided_at      timestamptz,
  completed_at    timestamptz,
  result          jsonb,
  CONSTRAINT alex_proposals_status CHECK (status IN ('pending', 'approved', 'cancelled', 'expired', 'succeeded', 'partial', 'failed'))
);
CREATE INDEX alex_proposals_conversation_idx ON alex_proposals (conversation_id, created_at DESC);
CREATE INDEX alex_proposals_user_idx ON alex_proposals (user_id, created_at DESC);

CREATE TABLE alex_usage (
  scope        text    NOT NULL,                    -- 'u:<user uuid>' or 'global'
  day          date    NOT NULL,                    -- UTC day
  ai_turns     integer NOT NULL DEFAULT 0,          -- conversation turns that used the AI provider
  ai_calls     integer NOT NULL DEFAULT 0,          -- provider calls (a turn with tools can make several)
  core_turns   integer NOT NULL DEFAULT 0,
  emails       integer NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, day)
);
