import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, readdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PostgresDatabase } from '../src/postgres/database.js';
import { migrate } from '../src/postgres/migrations.js';
import { verifyRestoredDatabase } from '../src/postgres/restoreIntegrity.js';

test('current recovery verifier fails closed on 024 schema and restored corruption', async t => {
  const url = new URL(process.env.POSTGRES_TEST_URL ?? '');
  assert.ok(['127.0.0.1', 'localhost', 'postgres'].includes(url.hostname) && url.pathname === '/postgres');
  const admin = new PostgresDatabase(url.href);
  const name = `ekavio_v210_recovery_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  const db = new PostgresDatabase(url.href);
  try {
    await migrate(db);
    await t.test('fresh latest schema reports 24 checksums and every new domain without row data', async () => {
      const proof = await verifyRestoredDatabase(db);
      assert.equal(proof.migrations.applied, 24);
      assert.equal(proof.migrations.expected, 24);
      assert.equal(proof.coverage.contractVersion, 'id-01c-recovery-integrity-v1');
      assert.equal(proof.coverage.reviewedThrough, '024_staff_mailbox_enrollment.sql');
      assert.deepEqual(proof.coverage.additionalMigrations, []);
      for (const table of ['identity_challenges', 'organization_roles', 'custom_field_values',
        'user_notifications', 'crm_leads', 'purchase_receipts', 'hr_leave_requests', 'hr_shift_assignments',
        'work_tasks', 'work_task_events', 'work_task_commands']) {
        assert.equal(proof.counts[table], '0');
      }
      assert.ok(Object.keys(proof.integrity).some(key => key.startsWith('fk:hr_leave_requests:')));
      assert.ok(Object.keys(proof.integrity).some(key => key.startsWith('check:purchase_order_lines:')));
      assert.ok(Object.values(proof.integrity).every(value => value === '0'));
    });
    await t.test('a lost contact column on an empty restored schema fails verification', async () => {
      await db.query('ALTER TABLE users RENAME COLUMN contact_phone TO displaced_contact');
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('ALTER TABLE users RENAME COLUMN displaced_contact TO contact_phone'); }
    });
    await t.test('a missing, unvalidated or altered contact-phone CHECK fails on an empty schema', async () => {
      assert.equal((await db.query('SELECT count(*)::text AS count FROM public.users')).rows[0]?.count, '0');
      const drop = 'ALTER TABLE public.users DROP CONSTRAINT users_contact_phone_format';
      const add = 'ALTER TABLE public.users ADD CONSTRAINT users_contact_phone_format CHECK';
      const canonical = String.raw`${add} (contact_phone ~ '^\+[1-9][0-9]{6,14}$')`;
      const verify = () => verifyRestoredDatabase(db);
      await db.query(drop);
      try {
        await assert.rejects(verify, /domain-integrity failures/);
        await db.query(canonical + ' NOT VALID');
        await assert.rejects(verify, /domain-integrity failures/);
        await db.query(drop);
        await db.query(add + ' (contact_phone IS NULL OR length(contact_phone) > 0)');
        await assert.rejects(verify, /domain-integrity failures/);
      } finally {
        await db.query('ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_contact_phone_format');
        await db.query(canonical);
      }
    });
    await t.test('staff invitation identity check, indexes and nullable phone are required even when empty', async () => {
      const table = 'public.staff_invitations';
      assert.equal((await db.query('SELECT count(*) FROM ' + table)).rows[0]?.count, '0');
      const requireFailure = async (change: string, restore: string) => {
        await db.query(change);
        try { await assert.rejects(() => verifyRestoredDatabase(db), /domain-integrity failures/); }
        finally { await db.query(restore); }
      };
      await requireFailure('ALTER TABLE ' + table + ' ALTER COLUMN phone SET NOT NULL',
        'ALTER TABLE ' + table + ' ALTER COLUMN phone DROP NOT NULL');
      const check = 'staff_invitation_open_identity';
      const { definition } = (await db.query<{ definition: string }>(
        'SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2',
        [table, check],
      )).rows[0]!;
      const drop = 'ALTER TABLE ' + table + ' DROP CONSTRAINT ' + check;
      const add = 'ALTER TABLE ' + table + ' ADD CONSTRAINT ' + check + ' ';
      await requireFailure(drop, add + definition);
      await requireFailure(drop + '; ' + add + 'CHECK (true)', drop + '; ' + add + definition);
      for (const name of ['staff_invitation_active_email', 'staff_invitation_active_phone']) {
        const { definition: index } = (await db.query<{ definition: string }>(
          'SELECT pg_get_indexdef($1::regclass) AS definition', ['public.' + name],
        )).rows[0]!;
        const remove = 'DROP INDEX public.' + name;
        await requireFailure(remove + '; ' + index.replace('CREATE UNIQUE INDEX', 'CREATE INDEX'),
          remove + '; ' + index);
        await requireFailure(remove, index);
      }
      await verifyRestoredDatabase(db);
    });
    await t.test('owner mailbox CHECKs must have canonical definitions and be validated on an empty table', async () => {
      const table = 'public.commercial_owner_mailbox_challenges';
      assert.equal((await db.query('SELECT count(*)::text AS count FROM ' + table)).rows[0]?.count, '0');
      for (const name of ['owner_mailbox_normalized_email', 'owner_mailbox_secret_hash', 'owner_mailbox_lifecycle']) {
        const { definition } = (await db.query<{ definition: string }>(
          'SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2',
          [table, name],
        )).rows[0]!;
        const drop = 'ALTER TABLE ' + table + ' DROP CONSTRAINT ' + name;
        const add = 'ALTER TABLE ' + table + ' ADD CONSTRAINT ' + name + ' ';
        await db.query(drop);
        try {
          await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/);
          await db.query(add + definition + ' NOT VALID');
          await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/);
          await db.query(drop);
          await db.query(add + 'CHECK (true)');
          await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/);
        } finally {
          await db.query('ALTER TABLE ' + table + ' DROP CONSTRAINT IF EXISTS ' + name);
          await db.query(add + definition);
        }
      }
      await verifyRestoredDatabase(db);
    });
    await t.test('owner mailbox key columns, foreign-key rules and current-index shape are exact', async () => {
      const table = 'public.commercial_owner_mailbox_challenges';
      const replaceConstraint = async (name: string, alternatives: string[]) => {
        const { definition } = (await db.query<{ definition: string }>(
          'SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2',
          [table, name],
        )).rows[0]!;
        const drop = 'ALTER TABLE ' + table + ' DROP CONSTRAINT ' + name;
        const add = 'ALTER TABLE ' + table + ' ADD CONSTRAINT ' + name + ' ';
        for (const alternative of alternatives) {
          await db.query(drop);
          try {
            if (alternative) await db.query(add + alternative);
            const expected = alternative.endsWith('NOT VALID') ? /foreign-key validation is incomplete/ : /integrity failures/;
            await assert.rejects(() => verifyRestoredDatabase(db), expected);
          } finally {
            await db.query('ALTER TABLE ' + table + ' DROP CONSTRAINT IF EXISTS ' + name);
            await db.query(add + definition);
          }
        }
      };
      await replaceConstraint('commercial_owner_mailbox_challenges_invitation_id_fkey', [
        'FOREIGN KEY (id) REFERENCES public.commercial_onboarding_invitations (id) ON DELETE RESTRICT',
        'FOREIGN KEY (invitation_id) REFERENCES public.users (id) ON DELETE RESTRICT',
        'FOREIGN KEY (invitation_id) REFERENCES public.commercial_onboarding_invitations (id) ON DELETE CASCADE',
        'FOREIGN KEY (invitation_id) REFERENCES public.commercial_onboarding_invitations (id) ON DELETE RESTRICT NOT VALID',
      ]);
      await replaceConstraint('commercial_owner_mailbox_challenges_pkey', ['', 'PRIMARY KEY (id, invitation_id)']);
      await replaceConstraint('commercial_owner_mailbox_challenges_secret_hash_key', ['', 'UNIQUE (secret_hash, invitation_id)']);

      const index = 'CREATE UNIQUE INDEX owner_mailbox_one_current ON ' + table;
      const predicate = ' WHERE consumed_at IS NULL AND revoked_at IS NULL';
      for (const alternative of ['', index + ' (invitation_id, normalized_email)' + predicate,
        index + ' (invitation_id) INCLUDE (normalized_email)' + predicate,
        index + ' (invitation_id) WHERE consumed_at IS NULL']) {
        await db.query('DROP INDEX public.owner_mailbox_one_current');
        try {
          if (alternative) await db.query(alternative);
          await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/);
        } finally {
          await db.query('DROP INDEX IF EXISTS public.owner_mailbox_one_current');
          await db.query(index + ' (invitation_id)' + predicate);
        }
      }
      await verifyRestoredDatabase(db);
    });
    await t.test('restored email-only accounts require a verified mailbox', async () => {
      const id = randomUUID();
      await db.query("INSERT INTO users(id,name,created_at,updated_at) VALUES ($1,'Test',now(),now())", [id]);
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('DELETE FROM users WHERE id=$1', [id]); }
    });
    await t.test('a missing current migration cannot inherit historical recovery PASS', async () => {
      const row = (await db.query('DELETE FROM schema_migrations WHERE name=$1 RETURNING *',
        ['024_staff_mailbox_enrollment.sql'])).rows[0]!;
      try { await assert.rejects(() => verifyRestoredDatabase(db), /001 through 024/); }
      finally { await db.query('INSERT INTO schema_migrations(name,checksum,applied_at) VALUES($1,$2,$3)',
        [row.name, row.checksum, row.applied_at]); }
    });
    await t.test('checksum changes fail rather than applying or repairing', async () => {
      const row = (await db.query("SELECT checksum FROM schema_migrations WHERE name='020_hr_plus.sql'")).rows[0]!;
      await db.query("UPDATE schema_migrations SET checksum=repeat('0',64) WHERE name='020_hr_plus.sql'");
      try { await assert.rejects(() => verifyRestoredDatabase(db), /checksum changed/); }
      finally { await db.query("UPDATE schema_migrations SET checksum=$1 WHERE name='020_hr_plus.sql'", [row.checksum]); }
    });
    await t.test('disabled immutable-history trigger fails', async () => {
      await db.query('ALTER TABLE hr_events DISABLE TRIGGER hr_events_immutable');
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('ALTER TABLE hr_events ENABLE TRIGGER hr_events_immutable'); }
    });
    await t.test('a restored composite FK orphan is detected independently of triggers', async () => {
      const user = randomUUID(), org = randomUUID(), membership = randomUUID();
      await db.withClient(async client => {
        await client.query("SET session_replication_role='replica'");
        try { await client.query("INSERT INTO memberships(id,user_id,organization_id,role,status,created_at,updated_at) VALUES($1,$2,$3,'staff','active',now(),now())",
          [membership, user, org]); }
        finally { await client.query("SET session_replication_role='origin'"); }
      });
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('DELETE FROM memberships WHERE id=$1', [membership]); }
    });
    await t.test('a dropped immutable-history guard is not mistaken for valid restored history', async () => {
      await db.query('DROP TRIGGER hr_events_immutable ON hr_events');
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('CREATE TRIGGER hr_events_immutable BEFORE UPDATE OR DELETE ON hr_events FOR EACH ROW EXECUTE FUNCTION ekavio_prevent_history_mutation()'); }
    });
    await t.test('populated stock projection corruption fails even with valid foreign keys', async () => {
      const org = randomUUID(), branch = randomUUID(), item = randomUUID();
      await db.query("INSERT INTO organizations(id,name,type,theme_mode,theme_primary_color,created_at,updated_at) VALUES($1,'STAGING V210 recovery','shop','light','#4F46E5',now(),now())", [org]);
      await db.query("INSERT INTO branches(id,organization_id,name,code,status,timezone,created_at,updated_at) VALUES($1,$2,'Main','main','active','Asia/Kolkata',now(),now())", [branch, org]);
      await db.query("INSERT INTO inventory_items(id,organization_id,name,unit_code,creation_idempotency_key,creation_command_fingerprint) VALUES($1,$2,'STAGING V210 item','unit',$3,repeat('a',64))", [item, org, randomUUID()]);
      const location = (await db.query('SELECT id FROM stock_locations WHERE branch_id=$1', [branch])).rows[0]!.id;
      await db.query('INSERT INTO stock_balances(organization_id,branch_id,item_id,location_id,quantity) VALUES($1,$2,$3,$4,1)', [org, branch, item, location]);
      try { await assert.rejects(() => verifyRestoredDatabase(db), /integrity failures/); }
      finally { await db.query('UPDATE stock_balances SET quantity=0 WHERE item_id=$1', [item]); }
      const proof = await verifyRestoredDatabase(db);
      assert.equal(proof.counts.inventory_items, '1');
      assert.equal(proof.integrity.stock_projection_mismatches, '0');
    });
    await t.test('final clean proof and no implicit migration or business writes', async () => {
      const before = (await db.query('SELECT name,checksum,applied_at FROM schema_migrations ORDER BY name')).rows;
      await verifyRestoredDatabase(db);
      assert.deepEqual((await db.query('SELECT name,checksum,applied_at FROM schema_migrations ORDER BY name')).rows, before);
    });
    await t.test('later migrations are checksum checked without a stale fixed count or invented domain certification', async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'ekavio-v210-future-schema-'));
      try {
        for (const file of (await readdir('postgres/migrations')).filter(file => file.endsWith('.sql'))) {
          await copyFile(path.join('postgres/migrations', file), path.join(directory, file));
        }
        await writeFile(path.join(directory, '025_acceptance_fixture.sql'), '-- Disposable future migration contract fixture\nSELECT 1;\n');
        await assert.rejects(() => verifyRestoredDatabase(db, directory), /zero pending migrations/);
        await migrate(db, directory);
        const proof = await verifyRestoredDatabase(db, directory);
        assert.equal(proof.migrations.applied, 25);
        assert.equal(proof.migrations.expected, 25);
        assert.equal(proof.coverage.reviewedThrough, '024_staff_mailbox_enrollment.sql');
        assert.deepEqual(proof.coverage.additionalMigrations, ['025_acceptance_fixture.sql']);
      } finally {
        const resolved = path.resolve(directory);
        assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('ekavio-v210-future-schema-'));
        await rm(resolved, { recursive: true });
      }
    });
  } finally {
    await db.close();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.close();
  }
});
