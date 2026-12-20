import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { currentSchemaVersion, migrateUp } from '../src/db/migrate';
import { createTestEnv } from './helpers';

describe('migration 0010 (newsletter)', () => {
  it('is additive, enforces its constraints, cascades on account deletion, keeps pseudonymised evidence, and its rollback removes only its own tables', async () => {
    const env = await createTestEnv();
    try {
      const { pool } = env; assert.equal(await currentSchemaVersion(pool), 12);
      const u = (await env.register()).user; const id = (await pool.query('SELECT id FROM users WHERE petali_id = $1', [u.petaliId])).rows[0].id;
      await assert.rejects(pool.query(`INSERT INTO newsletter_subscriptions (user_id, status) VALUES ($1, 'maybe')`, [id]), /newsletter_subscriptions_status/);
      await pool.query(`INSERT INTO newsletter_subscriptions (user_id, status) VALUES ($1, 'subscribed')`, [id]);
      await assert.rejects(pool.query(`INSERT INTO newsletter_events (user_id, email_hash, event, source) VALUES ($1, 'h', 'subscribed', 'telepathy')`, [id]), /newsletter_events_source/);
      await pool.query(`INSERT INTO newsletter_events (user_id, email_hash, event, source) VALUES ($1, 'h', 'subscribed', 'settings')`, [id]);
      await pool.query('DELETE FROM users WHERE id = $1', [id]);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM newsletter_subscriptions')).rows[0].n, 0);
      assert.equal((await pool.query('SELECT user_id FROM newsletter_events')).rows[0].user_id, null, 'evidence stays, unlinked');
      const keep = (await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0012_rollback.sql'), 'utf8'));   // newest first (0012 support inbox)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0011_rollback.sql'), 'utf8'));   // newest first (0011 security/Neurons)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0010_rollback.sql'), 'utf8'));
      assert.equal(await currentSchemaVersion(pool), 9);
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'newsletter_%'`)).rows[0].n, 0);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n, keep);
      assert.deepEqual((await migrateUp(pool)).applied, [10, 11, 12]);
    } finally { await env.close(); }
  });
});
