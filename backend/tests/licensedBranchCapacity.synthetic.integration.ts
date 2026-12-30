import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../src/postgres/database.js';
import { migrate } from '../src/postgres/migrations.js';
import { OrganizationAdministrationService } from '../src/services/organizationAdministrationService.js';

test('licensed branch allocation is atomic and tenant-scoped', { timeout: 90_000 }, async (t) => {
  const url = new URL(process.env.SYNTHETIC_BRANCH_PG_URL ?? '');
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/postgres');
  const admin = new PostgresDatabase(url.href);
  t.after(() => admin.close());
  const server = (await admin.query("SELECT current_setting('server_version_num') AS version")).rows;
  assert.equal(Number(server[0]?.version), 170011);
  const name = 'branch_ci_' + randomUUID().replaceAll('-', '');
  await admin.query('CREATE DATABASE ' + name);
  url.pathname = '/' + name;
  const db = new PostgresDatabase(url.href);
  t.after(async () => {
    const cleanup = new PostgresDatabase(new URL('/postgres', url).href);
    try { await db.close(); await cleanup.query('DROP DATABASE ' + name + ' WITH (FORCE)'); }
    finally { await cleanup.close(); }
  });
  await migrate(db);
  const user = randomUUID(), org = randomUUID(), foreign = randomUUID(), plan = randomUUID();
  await db.query("INSERT INTO users(id,name,created_at,updated_at) VALUES ($1,'Synthetic Owner',now(),now())", [user]);
  await db.query("INSERT INTO organizations(id,name,type,theme_mode,theme_primary_color,created_at,updated_at) SELECT id,'Synthetic Workspace','service','light','#000000',now(),now() FROM unnest($1::uuid[]) AS ids(id)", [[org, foreign]]);
  await db.query("INSERT INTO memberships(user_id,organization_id,role,status,created_at,updated_at) SELECT $1,id,'owner','active',now(),now() FROM unnest($2::uuid[]) AS ids(id)", [user,[org,foreign]]);
  await db.query("INSERT INTO plans(id,key,name,description,status,available,version,created_at,updated_at) VALUES ($1,'synthetic','Synthetic plan','Synthetic only','active',true,1,now(),now())", [plan]);
  await db.query("INSERT INTO subscriptions(organization_id,plan_id,status,source,starts_at,current_period_ends_at,created_at,updated_at) SELECT id,$1,'active','manual',now()-interval '1 day',now()+interval '1 day',now(),now() FROM unnest($2::uuid[]) AS ids(id)", [plan,[org,foreign]]);
  const service = new OrganizationAdministrationService(db);
  type Context = Parameters<typeof service.saveBranch>[0];
  const context = { organizationId: org, userId: user } as Context;
  const input = (code: string, status: 'active' | 'inactive' = 'active') => ({ name: code, code, timezone: 'Etc/UTC', status });
  const save = (code: string) => service.saveBranch(context, input(code));
  const limit = (value: number) => db.query("INSERT INTO plan_limits(plan_id,limit_key,value) VALUES ($1,'branches',$2) ON CONFLICT (plan_id,limit_key) DO UPDATE SET value=excluded.value", [plan,value]);
  const state = async () => (await db.query("SELECT (SELECT count(*) FROM branches WHERE organization_id=$1) AS branches,(SELECT count(*) FROM organization_admin_events WHERE organization_id=$1) AS audit", [org])).rows[0];
  const unavailable = { message: 'Organization branch capacity is not available', statusCode: 409 };
  const full = { message: 'Organization active branch capacity exceeded', statusCode: 409 };

  await t.test('missing, malformed and zero grants leave branch and audit state unchanged', async () => {
    const before = await state();
    await assert.rejects(save('missing'), unavailable);
    await assert.rejects(limit(-1), { code: '23514' });
    await assert.rejects(limit(1.5), { code: '22P02' });
    await assert.rejects(save('rejected-catalogue'), unavailable);
    await limit(0);
    await assert.rejects(save('zero'), unavailable);
    assert.deepEqual(await state(), before);
  });

  await t.test('create and reactivation contend for one active slot', async () => {
    await limit(2);
    await save('main');
    await service.saveBranch({...context,organizationId:foreign}, input('foreign-active'));
    const inactive = await service.saveBranch(context,input('sleeping','inactive'));
    const before = await state();
    const reactivate = () => service.saveBranch(context,{...input('sleeping'),version:inactive.version},inactive.id);
    const outcomes = await Promise.allSettled([save('race-create'),reactivate()]);
    assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
    const rejected = outcomes.find((result) => result.status === 'rejected');
    assert.equal(rejected?.reason.message, full.message);
    assert.equal(rejected?.reason.statusCode, full.statusCode);
    const after = await state();
    assert.equal(Number(after?.audit), Number(before?.audit) + 1);
    assert.equal(Number(after?.branches), Number(before?.branches) + Number(outcomes[0]?.status === 'fulfilled'));
    const active = await db.query("SELECT count(*)::int AS total FROM branches WHERE organization_id=$1 AND status='active'", [org]);
    assert.equal(active.rows[0]?.total, 2);
    await assert.rejects(save('full'), full);
    if (outcomes[1]?.status === 'rejected') await assert.rejects(reactivate(), full);
    assert.deepEqual(await state(), after);
  });
});
