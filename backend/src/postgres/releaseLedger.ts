import { createHash } from 'node:crypto';
import { Client } from 'pg';

import { readMigrations } from './migrations.js';

const requiredMigration = '024_staff_mailbox_enrollment.sql';

export const readReleaseManifest = async () => {
  const migrations = await readMigrations();
  if (migrations[23]?.name !== requiredMigration || migrations.slice(0, 24).some(({ name }, i) =>
    !name.startsWith(String(i + 1).padStart(3, '0') + '_'))) {
    throw new Error('Required migration is absent from the release');
  }
  const digest = createHash('sha256');
  const checksums = new Map<string, string>();
  for (const { name, checksum } of migrations) {
    digest.update(name).update(' ').update(checksum).update('\n');
    checksums.set(name, checksum);
  }
  return { digest: digest.digest('hex'), checksums };
};

export const assertReleaseLedger = async (connectionString: string, approvedDigest: string): Promise<void> => {
  const { digest, checksums } = await readReleaseManifest();
  if (digest !== approvedDigest) throw new Error('Production release approval does not match the migration inventory');

  const client = new Client({ connectionString, connectionTimeoutMillis: 5000, query_timeout: 6000 });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM public.schema_migrations ORDER BY name',
    );
    await client.query('ROLLBACK');

    if (rows.length !== checksums.size
      || rows.some(({ name, checksum }) => checksums.get(name) !== checksum.trim() || !checksums.delete(name))) {
      throw new Error('Migration ledger does not match the approved inventory');
    }
  } catch {
    throw new Error('Production migration ledger verification failed');
  } finally {
    await client.end();
  }
};
