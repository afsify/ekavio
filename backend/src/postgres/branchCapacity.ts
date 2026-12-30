import type { PoolClient } from 'pg';
import { calculateEffectiveEntitlements } from '../services/entitlementService.js';
import { AppError } from '../utils/AppError.js';
import { PostgresCommercialRepository } from './commercialRepository.js';
import type { PostgresDatabase } from './database.js';

// Call under the catalogue and organization locks, on the mutation's client.
export async function assertActiveBranchCapacity(
  database: PostgresDatabase,
  client: PoolClient,
  organizationId: string,
  additional: 0 | 1,
): Promise<void> {
  const now = (await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]!.now;
  const snapshot = await new PostgresCommercialRepository(database).loadSnapshot(organizationId, client);
  const limit = calculateEffectiveEntitlements(organizationId, snapshot, now).limits.branches;
  if (limit === null || !Number.isSafeInteger(limit) || limit < 1) {
    throw new AppError('Organization branch capacity is not available', 409);
  }

  const { rows } = await client.query<{ active: number }>(
    "SELECT count(*)::int AS active FROM branches WHERE organization_id=$1 AND status='active'",
    [organizationId],
  );
  if (rows[0]!.active + additional > limit) {
    throw new AppError('Organization active branch capacity exceeded', 409);
  }
}
