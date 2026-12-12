import assert from 'node:assert/strict';
import { PostgresDatabase } from './dist/postgres/database.js';
import { lockOrganizationSeats, readSeatCapacity } from './dist/postgres/seatCapacity.js';

const db = new PostgresDatabase(process.env.DATABASE_URL);
try {
  await db.transaction(async (client) => {
    const { rows } = await client.query(
      "SELECT o.id, o.name, u.platform_role, m.role, m.status AS member_status, b.code, b.timezone,"
      + " p.key, s.status, s.source, a.authority"
      + " FROM organizations o JOIN memberships m ON m.organization_id=o.id JOIN users u ON u.id=m.user_id"
      + " JOIN membership_branch_assignments mba ON mba.membership_id=m.id AND mba.organization_id=o.id"
      + " JOIN branches b ON b.id=mba.branch_id AND b.organization_id=o.id"
      + " JOIN subscriptions s ON s.organization_id=o.id JOIN plans p ON p.id=s.plan_id"
      + " CROSS JOIN operational_runtime_authority a",
    );
    assert.equal(rows.length, 1);
    const { id, ...state } = rows[0];
    assert.deepEqual(state, {
      name: 'Synthetic Workspace', platform_role: 'operator', role: 'admin', member_status: 'active',
      code: 'main', timezone: 'Asia/Kolkata', key: 'pilot-core', status: 'trialing', source: 'pilot', authority: 'postgresql',
    });
    await lockOrganizationSeats(client, id);
    assert.deepEqual(await readSeatCapacity(db, client, id), {
      allowed: 5, occupied: 1, reserved: 0, available: 4, overCapacity: false,
    });
    const counts = await client.query(
      'SELECT (SELECT count(*)::int FROM organizations) AS organizations,'
      + ' (SELECT count(*)::int FROM branches) AS branches, (SELECT count(*)::int FROM users) AS users,'
      + ' (SELECT count(*)::int FROM memberships) AS memberships, (SELECT count(*)::int FROM subscriptions) AS subscriptions,'
      + ' (SELECT count(*)::int FROM module_definitions) AS modules, (SELECT count(*)::int FROM add_ons) AS add_ons,'
      + ' (SELECT count(*)::int FROM user_email_identities) AS emails,'
      + ' (SELECT count(*)::int FROM manual_commercial_payments) AS payments,'
      + ' (SELECT count(*)::int FROM operational_runtime_authority) AS authority',
    );
    assert.deepEqual(counts.rows, [{
      organizations: 1, branches: 1, users: 1, memberships: 1, subscriptions: 1,
      modules: 8, add_ons: 8, emails: 0, payments: 0, authority: 1,
    }]);
  });
} finally {
  await db.close();
}
