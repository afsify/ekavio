import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import { readReleaseManifest } from '../postgres/releaseLedger.js';

const inventoryDigest = '24f70e0fb0514e58774ec33a5161d60ac2f834435678d648d21a030d039ebbb8';

export const bootstrapLedgerMismatch = 'Staging bootstrap requires the canonical 001–024 migration ledger';
export const bootstrapNotFresh = 'Staging bootstrap requires a fresh target. Existing or partial state must be reviewed without rerunning bootstrap.';

// Seed rows from migrations 018–021, in key order. These are the SQL seed
// values, before reconcileCatalogue applies the runtime catalogue.
const seeds = [
  {
    module: ['crm', 'CRM & Follow-ups', 'Leads, pipeline, assignments, manual follow-ups, Customer conversion and CRM reports.', 'customer-experience'],
    addOn: ['module-crm', 'CRM & Follow-ups Module', 'Optional manually activated CRM access.'],
  },
  {
    module: ['hr_plus', 'HR Plus', 'Leave, work calendars and published shifts. Attendance is separately entitled and records distinct actual facts.', 'workforce'],
    addOn: ['module-hr-plus', 'HR Plus Module', 'Optional leave and scheduling; does not include Attendance.'],
  },
  {
    module: ['purchasing', 'Suppliers & Purchasing', 'Supplier directory and purchase documents. Inventory access is independently required for item orders and receiving.', 'operations'],
    addOn: ['module-purchasing', 'Suppliers & Purchasing Module', 'Optional purchasing; receiving additionally requires Inventory access.'],
  },
  {
    module: ['tasks', 'Tasks', 'Branch-scoped assigned work and immutable task history.', 'workforce'],
    addOn: ['module-tasks', 'Tasks Module', 'Optional manually entitled assigned work.'],
  },
] as const;

export async function assertFreshBootstrapState(client: PoolClient): Promise<void> {
  const manifest = await readReleaseManifest();
  if (manifest.digest !== inventoryDigest || manifest.checksums.size !== 24) {
    throw new Error(bootstrapLedgerMismatch);
  }

  // Queries must fail if row-level security would hide pre-existing data.
  await client.query('SET LOCAL row_security = off');
  const tables = await client.query<{ qualified_name: string; kind: string; expected_seed_table: boolean }>(`
    SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS qualified_name,
           c.relkind AS kind,
           n.nspname = 'public' AND c.relname IN (
             'schema_migrations', 'module_definitions', 'add_ons', 'add_on_modules'
           ) AS expected_seed_table
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'm', 'f')
      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  `);
  const seedTables = tables.rows.filter(({ expected_seed_table }) => expected_seed_table);
  // Reject foreign tables before running any row query. A missing seed table
  // or one replaced by a view is also incompatible with this fresh install.
  if (tables.rows.some(({ kind }) => kind === 'f')
    || seedTables.length !== 4 || seedTables.some(({ kind }) => kind !== 'r')) {
    throw new Error(bootstrapNotFresh);
  }

  const ledger = await client.query<{ name: string; checksum: string }>(`
    SELECT name, checksum FROM public.schema_migrations ORDER BY name COLLATE "C" LIMIT 25
  `);
  if (!isDeepStrictEqual(
    ledger.rows.map(({ name, checksum }) => [name, checksum]),
    [...manifest.checksums],
  )) throw new Error(bootstrapLedgerMismatch);

  const probes = tables.rows.filter(({ expected_seed_table }) => !expected_seed_table)
    .map(({ qualified_name }) => `EXISTS (SELECT 1 FROM ONLY ${qualified_name})`);
  const populated = await client.query<{ found: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata)
      ${probes.map((probe) => `OR ${probe}`).join('\n')} AS found
  `);
  if (populated.rows[0]?.found !== false) throw new Error(bootstrapNotFresh);

  const modules = await client.query<{ seed: unknown }>(`
    SELECT pg_catalog.jsonb_build_array(key, display_name, description, category,
                            commercial_type, status, version, legacy_mongo_id) AS seed
    FROM public.module_definitions ORDER BY key COLLATE "C" LIMIT 5
  `);
  const addOns = await client.query<{ seed: unknown }>(`
    SELECT pg_catalog.jsonb_build_array(key, name, description, status, available, version, legacy_mongo_id) AS seed
    FROM public.add_ons ORDER BY key COLLATE "C" LIMIT 5
  `);
  const links = await client.query<{ seed: unknown }>(`
    SELECT pg_catalog.jsonb_build_array(a.key, m.key) AS seed
    FROM public.add_on_modules am
    LEFT JOIN public.add_ons a ON a.id = am.add_on_id
    LEFT JOIN public.module_definitions m ON m.id = am.module_definition_id
    ORDER BY a.key COLLATE "C", m.key COLLATE "C" LIMIT 5
  `);
  if (!isDeepStrictEqual(modules.rows.map(({ seed }) => seed),
      seeds.map(({ module }) => [...module, 'purchasable', 'active', 1, null]))
    || !isDeepStrictEqual(addOns.rows.map(({ seed }) => seed),
      seeds.map(({ addOn }) => [...addOn, 'active', true, 1, null]))
    || !isDeepStrictEqual(links.rows.map(({ seed }) => seed),
      seeds.map(({ module, addOn }) => [addOn[0], module[0]]))) {
    throw new Error(bootstrapNotFresh);
  }
}
