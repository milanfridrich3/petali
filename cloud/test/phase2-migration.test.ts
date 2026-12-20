import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { Pool } from 'pg';
import { DEFAULT_MIGRATIONS_DIR, migrateUp, currentSchemaVersion } from '../src/db/migrate';
import { TEST_DATABASE_URL } from './helpers';

// Migration 0008 (date of birth, parental consent) against a populated version-7 database, its rollback script, and re-application.
async function withSchema(fn: (pool: Pool, dir: string) => Promise<void>) {
  const admin = new Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  const schema = `m_${randomBytes(6).toString('hex')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2, options: `-c search_path=${schema}` });
  const dir = mkdtempSync(path.join(tmpdir(), 'mig8-'));
  try { await fn(pool, dir); } finally { rmSync(dir, { recursive: true, force: true }); await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
}
const upTo7 = (dir: string) => { for (const f of readdirSync(DEFAULT_MIGRATIONS_DIR).filter((x) => /^000[1-7]_/.test(x))) copyFileSync(path.join(DEFAULT_MIGRATIONS_DIR, f), path.join(dir, f)); };

describe('migration 0008 on a populated database', () => {
  it('is additive: every existing row and column is unchanged, existing accounts have no date of birth and nothing required, and the new table is empty', async () => {
    await withSchema(async (pool, dir) => {
      upTo7(dir); assert.deepEqual((await migrateUp(pool, dir)).applied, [1, 2, 3, 4, 5, 6, 7]);
      const owner = (await pool.query(`INSERT INTO users (petali_id, email, email_normalized, password_hash, display_name) VALUES ('PTL-0000-0000-0001','a@x.com','a@x.com','hash','Parent') RETURNING id`)).rows[0].id;
      const kid = (await pool.query(`INSERT INTO users (petali_id, email, email_normalized, password_hash) VALUES ('PTL-0000-0000-0002','b@x.com','b@x.com','hash') RETURNING id`)).rows[0].id;
      const fam = (await pool.query(`INSERT INTO families (name, created_by) VALUES ('Home', $1) RETURNING id`, [owner])).rows[0].id;
      await pool.query(`INSERT INTO family_members (family_id, user_id, role, is_owner) VALUES ($1,$2,'parent',true)`, [fam, owner]);
      const km = (await pool.query(`INSERT INTO family_members (family_id, user_id, role, is_owner) VALUES ($1,$2,'child',false) RETURNING id`, [fam, kid])).rows[0].id;
      await pool.query(`INSERT INTO family_wellbeing_rules (family_id, member_id, kind, config, status, proposed_by) VALUES ($1,$2,'limit','{"enabled":true,"scope":"total","minutes":60,"warnAtPercent":80,"deviceIds":[]}'::jsonb,'active',NULL)`, [fam, km]);
      const snap = async () => JSON.stringify([(await pool.query('SELECT id, petali_id, email, password_hash, display_name, created_at FROM users ORDER BY id')).rows, (await pool.query('SELECT * FROM family_members ORDER BY id')).rows, (await pool.query('SELECT id, family_id, member_id, kind, config, status, version FROM family_wellbeing_rules')).rows]);
      const before = await snap();
      assert.deepEqual((await migrateUp(pool)).applied, [8, 9, 10, 11, 12]); assert.equal(await currentSchemaVersion(pool), 12);
      assert.equal(await snap(), before, 'nothing that existed changed');
      const u = (await pool.query('SELECT date_of_birth, dob_required FROM users ORDER BY petali_id')).rows; assert.deepEqual(u, [{ date_of_birth: null, dob_required: false }, { date_of_birth: null, dob_required: false }]);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM parental_consents')).rows[0].n, 0);
      assert.equal((await migrateUp(pool)).applied.length, 0, 'running it again does nothing');
    });
  });
  it('the constraints hold: an impossible date, a second live consent for one child and a reused code hash are refused; deleting a user cascades only its own consent rows', async () => {
    await withSchema(async (pool, dir) => {
      upTo7(dir); await migrateUp(pool, dir); await migrateUp(pool);
      const mk = async (n: number) => (await pool.query(`INSERT INTO users (petali_id, email, email_normalized, password_hash) VALUES ($1,$2,$2,'h') RETURNING id`, [`PTL-0000-0000-000${n}`, `u${n}@x.com`])).rows[0].id;
      const [c, p, p2] = [await mk(1), await mk(2), await mk(3)];
      await assert.rejects(() => pool.query(`UPDATE users SET date_of_birth = DATE '1850-01-01' WHERE id = $1`, [c]));
      await assert.rejects(() => pool.query(`UPDATE users SET date_of_birth = CURRENT_DATE + 30 WHERE id = $1`, [c]));
      await pool.query(`UPDATE users SET date_of_birth = DATE '2016-03-04' WHERE id = $1`, [c]);
      await pool.query(`INSERT INTO parental_consents (child_user_id, status, code_hash, expires_at) VALUES ($1,'requested','h1', now() + interval '7 days')`, [c]);
      await assert.rejects(() => pool.query(`INSERT INTO parental_consents (child_user_id, status, code_hash, expires_at) VALUES ($1,'requested','h2', now() + interval '7 days')`, [c]), 'one live record per child');
      await assert.rejects(() => pool.query(`INSERT INTO parental_consents (child_user_id, status, expires_at) VALUES ($1,'approved', now())`, [p]).then(() => pool.query(`INSERT INTO parental_consents (child_user_id, status, code_hash, expires_at) VALUES ($1,'requested','h1', now())`, [p])), 'a code hash is unique');
      await assert.rejects(() => pool.query(`INSERT INTO parental_consents (child_user_id, status, expires_at) VALUES ($1,'maybe', now())`, [p2]));
      await pool.query(`UPDATE parental_consents SET status = 'approved', parent_user_id = $2, code_hash = NULL WHERE child_user_id = $1 AND status = 'requested'`, [c, p2]);
      await pool.query('DELETE FROM users WHERE id = $1', [p2]);                                           // the approving parent disappears: the record stays, without a parent
      const row = (await pool.query('SELECT status, parent_user_id FROM parental_consents WHERE child_user_id = $1', [c])).rows[0]; assert.equal(row.parent_user_id, null);
      await pool.query('DELETE FROM users WHERE id = $1', [c]); assert.equal((await pool.query('SELECT count(*)::int AS n FROM parental_consents WHERE child_user_id = $1', [c])).rows[0].n, 0);
    });
  });
  it('the rollback script restores the version-7 shape without touching other data, and 0008 can be applied again afterwards', async () => {
    await withSchema(async (pool, dir) => {
      upTo7(dir); await migrateUp(pool, dir); await migrateUp(pool);
      const u = (await pool.query(`INSERT INTO users (petali_id, email, email_normalized, password_hash) VALUES ('PTL-0000-0000-0001','a@x.com','a@x.com','h') RETURNING id`)).rows[0].id;
      await pool.query(`UPDATE users SET date_of_birth = DATE '1990-01-01' WHERE id = $1`, [u]);
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0012_rollback.sql'), 'utf8'));   // newest first (0012 support inbox)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0011_rollback.sql'), 'utf8'));   // newest first (0011 security/Neurons)
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0010_rollback.sql'), 'utf8'));   // newest first: 0010 (newsletter), then 0009 (Alex), before 0008
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0009_rollback.sql'), 'utf8'));
      await pool.query(readFileSync(path.join(__dirname, '..', 'db-rollback', '0008_rollback.sql'), 'utf8'));
      assert.equal(await currentSchemaVersion(pool), 7);
      const cols = (await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND table_schema = current_schema()`)).rows.map((x) => x.column_name);
      assert.ok(!cols.includes('date_of_birth') && !cols.includes('dob_required'));
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 1);
      assert.deepEqual((await migrateUp(pool)).applied, [8, 9, 10, 11, 12]);
    });
  });
  it('the migration file itself is additive (no DROP, DELETE, TRUNCATE, RENAME or ALTER COLUMN)', () => {
    const sql = readFileSync(path.join(DEFAULT_MIGRATIONS_DIR, '0008_age_and_parental_consent.sql'), 'utf8').replace(/--.*$/gm, '');
    assert.ok(!/\b(DROP|DELETE\s+FROM|TRUNCATE|RENAME|ALTER\s+COLUMN)\b/i.test(sql));
  });
});
