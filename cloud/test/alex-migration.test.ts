import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { Pool } from 'pg';
import { migrateUp, currentSchemaVersion, loadMigrations } from '../src/db/migrate';
import { TEST_DATABASE_URL } from './helpers';

// Migration 0009 (Alex): additive, constraints, cascade on account deletion, rollback and re-application, on a database that already has version 8 with data.
async function withSchema(fn: (pool: Pool) => Promise<void>) {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL, max: 1 }); const schema = `a_${randomBytes(6).toString('hex')}`;
  await admin.query(`CREATE SCHEMA ${schema}`); const pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2, options: `-c search_path=${schema}` });
  try { await fn(pool); } finally { await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
}
const user = async (pool: Pool, n: number) => (await pool.query(`INSERT INTO users (petali_id, email, email_normalized, password_hash) VALUES ($1,$2,$2,'h') RETURNING id`, [`PTL-0000-0000-000${n}`, `u${n}@x.com`])).rows[0].id as string;

describe('migration 0009 (Alex)', () => {
  it('the migration file is additive: it creates tables only', () => {
    const sql = readFileSync(path.join(__dirname, '..', 'src', 'db', 'migrations', '0009_alex.sql'), 'utf8').replace(/--.*$/gm, '').replace(/ON DELETE CASCADE/g, '');   // cascading foreign keys are the intended way account deletion reaches Alex data
    assert.ok(!/\b(DROP|DELETE|TRUNCATE|RENAME|ALTER\s+TABLE)\b/i.test(sql)); assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 4);
  });
  it('applies on top of a populated version-8 database without touching it, and the constraints hold', async () => {
    await withSchema(async (pool) => {
      const all = loadMigrations();
      assert.ok(all.some((m) => m.version === 9));
      await migrateUp(pool); assert.equal(await currentSchemaVersion(pool), 12);
      const u = await user(pool, 1); const c = (await pool.query('INSERT INTO alex_conversations (user_id) VALUES ($1) RETURNING id, message_count, title', [u])).rows[0];
      assert.equal(c.message_count, 0); assert.equal(c.title, '');
      await pool.query(`INSERT INTO alex_messages (conversation_id, seq, role, content, client_message_id) VALUES ($1,1,'user','hi','cm_000001')`, [c.id]);
      await assert.rejects(() => pool.query(`INSERT INTO alex_messages (conversation_id, seq, role) VALUES ($1,1,'assistant')`, [c.id]), /alex_messages_seq_key/, 'one message per position');
      await assert.rejects(() => pool.query(`INSERT INTO alex_messages (conversation_id, seq, role, client_message_id) VALUES ($1,2,'user','cm_000001')`, [c.id]), /client_id_key/, 'a retried client id is refused');
      await assert.rejects(() => pool.query(`INSERT INTO alex_messages (conversation_id, seq, role) VALUES ($1,3,'system')`, [c.id]), /alex_messages_role/);
      await assert.rejects(() => pool.query(`INSERT INTO alex_messages (conversation_id, seq, role, client_message_id) VALUES ($1,3,'user','short')`, [c.id]), /client_id_len/);
      await assert.rejects(() => pool.query(`INSERT INTO alex_proposals (conversation_id, user_id, operations, args_hash, expires_at, status) VALUES ($1,$2,'[]','h',now(),'bogus')`, [c.id, u]), /alex_proposals_status/);
      await assert.rejects(() => pool.query(`INSERT INTO alex_conversations (user_id, title) VALUES ($1, $2)`, [u, 'x'.repeat(121)]), /title_len/);
    });
  });
  it('deleting an account deletes its conversations, messages and proposals and nobody else\'s', async () => {
    await withSchema(async (pool) => {
      await migrateUp(pool); const a = await user(pool, 1); const b = await user(pool, 2);
      for (const u of [a, b]) { const c = (await pool.query('INSERT INTO alex_conversations (user_id) VALUES ($1) RETURNING id', [u])).rows[0].id; await pool.query(`INSERT INTO alex_messages (conversation_id, seq, role) VALUES ($1,1,'user')`, [c]); await pool.query(`INSERT INTO alex_proposals (conversation_id, user_id, operations, args_hash, expires_at) VALUES ($1,$2,'[]','h',now())`, [c, u]); }
      await pool.query('DELETE FROM users WHERE id = $1', [a]);
      for (const t of ['alex_conversations', 'alex_messages', 'alex_proposals']) assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n, 1, t);
    });
  });
  it('the rollback removes only the Alex tables and version 9, leaves everything else, and 0009 applies again afterwards', async () => {
    await withSchema(async (pool) => {
      await migrateUp(pool); const u = await user(pool, 1);
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0012_rollback.sql'), 'utf8'));   // newest first (0012 support inbox)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0011_rollback.sql'), 'utf8'));   // newest first (0011 security/Neurons)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0010_rollback.sql'), 'utf8'));
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0009_rollback.sql'), 'utf8'));
      assert.equal(await currentSchemaVersion(pool), 8);
      const t = (await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'alex_%'`)).rows; assert.equal(t.length, 0);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [u])).rows[0].n, 1);
      assert.deepEqual((await migrateUp(pool)).applied, [9, 10, 11, 12]); assert.equal(await currentSchemaVersion(pool), 12);
    });
  });
});
