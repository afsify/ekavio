import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { PLAN_KEYS } from '../commercial/catalogue.js';
import { activateOperationalAuthority } from '../domains/queue/operationalAuthority.js';
import { PostgresAuditRepository } from '../postgres/auditRepository.js';
import { PostgresCommercialRepository } from '../postgres/commercialRepository.js';
import { PostgresDatabase } from '../postgres/database.js';
import { assertActiveBranchCapacity } from '../postgres/branchCapacity.js';
import { assertSeatCapacity, lockSeatCatalogue } from '../postgres/seatCapacity.js';
import { lockNewPhone, requireNewPassword, requirePhone } from '../services/identityPolicy.js';
import { loadStagingBootstrapConfig } from './stagingBootstrapConfig.js';
import { assertFreshBootstrapState, bootstrapLedgerMismatch, bootstrapNotFresh } from './stagingBootstrapFreshState.js';

dotenv.config({ quiet: true });
const config = loadStagingBootstrapConfig(process.env);
const phone = requirePhone(config.phone);
const password = requireNewPassword(config.password);
const database = new PostgresDatabase(config.databaseUrl);
const commercial = new PostgresCommercialRepository(database);
const audit = new PostgresAuditRepository(database);

try {
  const passwordHash = await bcrypt.hash(password, 12);
  const identity = await database.atomic(async (client) => {
    // Repository calls below share this transaction. The exclusive catalogue
    // lock also serializes competing bootstrap invocations before the fresh check.
    await lockSeatCatalogue(client, true);
    await assertFreshBootstrapState(client);

    await commercial.reconcileCatalogue();
    await lockNewPhone(client, phone);
    const organization = await client.query<{ id: string }>(`
      INSERT INTO organizations (name, type, theme_mode, theme_primary_color, created_at, updated_at)
      VALUES ($1, $2, 'light', '#4F46E5', NOW(), NOW())
      RETURNING id
    `, [config.organizationName, config.organizationType]);
    const organizationId = organization.rows[0]!.id;
    const user = await client.query<{ id: string }>(`
      INSERT INTO users (name, phone, password_hash, created_at, updated_at)
      VALUES ($1, $2, $3, NOW(), NOW())
      RETURNING id
    `, [config.userName, phone, passwordHash]);
    const userId = user.rows[0]!.id;

    // updateSubscription locks the organization through commit. The explicit
    // Pilot Core trial supplies capacity before the first membership is admitted.
    await commercial.updateSubscription(organizationId, userId, {
      planKey: PLAN_KEYS.PILOT_CORE,
      addOns: [],
      status: 'trialing',
      source: 'pilot',
    });
    await assertSeatCapacity(database, client, organizationId, 1);
    await assertActiveBranchCapacity(database, client, organizationId, 1);

    const branch = await client.query<{ id: string }>(`
      INSERT INTO branches (organization_id, name, code, status, timezone, created_at, updated_at)
      VALUES ($1, 'Main', 'main', 'active', $2, NOW(), NOW())
      RETURNING id
    `, [organizationId, config.branchTimezone]);
    const branchId = branch.rows[0]!.id;
    const membership = await client.query<{ id: string }>(`
      INSERT INTO memberships (user_id, organization_id, role, status, created_at, updated_at)
      VALUES ($1, $2, 'admin', 'active', NOW(), NOW())
      RETURNING id
    `, [userId, organizationId]);
    const membershipId = membership.rows[0]!.id;
    await client.query(`
      INSERT INTO membership_branch_assignments (membership_id, branch_id, organization_id)
      VALUES ($1, $2, $3)
    `, [membershipId, branchId, organizationId]);

    // The explicit staging operator grant is separate from the tenant role.
    const operator = await client.query(`
      UPDATE users SET platform_role = 'operator', updated_at = NOW() WHERE id = $1
    `, [userId]);
    if (operator.rowCount !== 1) throw new Error('Staging operator assignment failed');
    await audit.create({
      organizationId, actorUserId: userId, action: 'commercial.subscription.updated',
      details: { source: 'synthetic_staging_bootstrap', plan: PLAN_KEYS.PILOT_CORE, status: 'trialing' },
      ipAddress: null,
    });
    await audit.create({
      organizationId, actorUserId: userId, action: 'membership.created',
      details: { source: 'synthetic_staging_bootstrap', membershipId, role: 'admin', platformRole: 'operator' },
      ipAddress: null,
    });
    await activateOperationalAuthority(database);
    return { userId, organizationId, branchId, membershipId };
  });

  console.log(JSON.stringify({ status: 'ready', ...identity }));
} catch (error) {
  // Keep SQL, credentials and bootstrap inputs out of shared command output.
  const message = error instanceof Error ? error.message : '';
  console.error(message === bootstrapNotFresh || message === bootstrapLedgerMismatch
    ? message
    : 'Staging bootstrap failed. Inspect the target state before any further action.');
  process.exitCode = 1;
} finally {
  await database.close();
}
