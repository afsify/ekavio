import { EmailCapture } from './helpers/emailCapture.js';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { PostgresCommercialRepository } from '../src/postgres/commercialRepository.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { verifyRestoredDatabase } from '../src/postgres/restoreIntegrity.js';
import { IdentityAccountService } from '../src/services/identityAccountService.js';
import { PostgresIdentityRepository } from '../src/postgres/identityRepository.js';
import { PostgresManualCommercialRepository } from '../src/postgres/manualCommercialRepository.js';
import { getMigrationStatus, migrate } from '../src/postgres/migrations.js';
import { PostgresPublicCommercialRepository } from '../src/postgres/publicCommercialRepository.js';
import { PostgresSessionRepository } from '../src/postgres/sessionRepository.js';
import { createAuthService } from '../src/services/authService.js';
import { createEntitlementService } from '../src/services/entitlementService.js';
import { createManualCommercialService } from '../src/services/manualCommercialService.js';
import { createPublicCommercialService } from '../src/services/publicCommercialService.js';
import { createRefreshSessionManager } from '../src/services/sessionService.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

test('V2-06B5B agreement, payment, onboarding, and atomic provisioning', async (context) => {
  const adminUrl = process.env.POSTGRES_TEST_URL;
  assert.ok(adminUrl, 'POSTGRES_TEST_URL is required');
  const parsed = new URL(adminUrl);
  assert.ok(['localhost', '127.0.0.1', 'postgres'].includes(parsed.hostname));
  assert.equal(parsed.pathname, '/postgres');

  const databaseName = `ekavio_v206b5b_${randomUUID().replaceAll('-', '')}`;
  const admin = new PostgresDatabase(adminUrl);
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${databaseName}`;
  const database = new PostgresDatabase(databaseUrl.toString());
  const temporaryMigrations = await mkdtemp(path.join(tmpdir(), 'ekavio-v206b5b-'));
  context.after(async () => {
    await database.close();
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [databaseName]);
    await admin.query(`DROP DATABASE "${databaseName}"`);
    await admin.close();
    await rm(temporaryMigrations, { recursive: true, force: true });
  });

  const migrationDirectory = path.resolve(process.cwd(), 'postgres', 'migrations');
  const accepted = (await readdir(migrationDirectory)).filter((name) => name.endsWith('.sql') && Number(name.slice(0, 3)) <= 22);
  for (const name of accepted.filter(name => Number(name.slice(0, 3)) <= 6)) {
    await copyFile(path.join(migrationDirectory, name), path.join(temporaryMigrations, name));
  }
  await migrate(database, temporaryMigrations);
  assert.equal((await getMigrationStatus(database, temporaryMigrations)).length, 6);
  for (const name of accepted.filter(name => Number(name.slice(0, 3)) > 6)) {
    await copyFile(path.join(migrationDirectory, name), path.join(temporaryMigrations, name));
  }
  await migrate(database, temporaryMigrations);
  assert.equal((await database.query<{ count: string }>(
    'SELECT COUNT(*)::text AS count FROM schema_migrations',
  )).rows[0]?.count, '22');

  const commercialRepository = new PostgresCommercialRepository(database);
  await commercialRepository.reconcileCatalogue();
  const operatorId = randomUUID();
  const tenantAdminId = randomUUID();
  const base = new Date();
  await database.query(`
    INSERT INTO users
      (id, legacy_mongo_id, name, phone, password_hash, platform_role, created_at, updated_at)
    VALUES
      ($1, 'aaaaaaaaaaaaaaaaaaaaaaaa', 'Platform Operator', '+919000000001', NULL, 'operator', $3, $3),
      ($2, 'bbbbbbbbbbbbbbbbbbbbbbbb', 'Tenant Admin', '+919000000002', NULL, NULL, $3, $3)
  `, [operatorId, tenantAdminId, base]);

  const publicRepository = new PostgresPublicCommercialRepository(database);
  for (const [offerType, key, monthly] of [
    ['plan', 'pilot-core', '10000'],
    ['add_on', 'module-inventory', '2500'],
    ['add_on', 'module-queue', '1000'],
  ] as const) {
    await publicRepository.upsertPricing(offerType, key, operatorId, {
      currency: 'INR', monthlyPriceMinor: monthly, yearlyPriceMinor: null,
      published: true, displayOrder: 1, marketingLabel: null,
    });
  }
  const publicService = createPublicCommercialService(publicRepository, { now: () => base });
  const repository = new PostgresManualCommercialRepository(database);
  const capture = new EmailCapture();
  const service = createManualCommercialService(repository, {
    email: () => capture,
    normalizePhone: (phone) => phone.startsWith('+') ? phone : `+91${phone.replace(/^0+/, '')}`,
    now: () => base,
    hashPassword: (password) => bcrypt.hash(password, 4),
  });
  const requestMailbox = async (handoff: string) => {
    const before = capture.messages.length;
    service.requestMailboxSetup(handoff);
    await service.awaitPendingDeliveries();
    assert.equal(capture.messages.length, before + 1);
    assert.equal(capture.messages.at(-1)?.purpose, 'commercial_owner_setup');
    return new URLSearchParams(new URL(capture.messages.at(-1)!.url).hash.slice(1)).get('mailbox')!;
  };
  let phoneCounter = 100;
  const createRequest = async (
    values: { phone?: string; planKey?: string | null; addOnKeys?: string[]; email?: string } = {},
  ) => {
    const receipt = await publicService.submitRequest({
      businessName: `Integration Business ${phoneCounter}`,
      businessType: 'Clinic',
      contactName: 'Customer Owner',
      phone: values.phone ?? `+91910000${String(phoneCounter++).padStart(4, '0')}`,
      billingCycle: 'monthly',
      planKey: values.planKey === undefined ? 'pilot-core' : values.planKey,
      addOnKeys: values.addOnKeys ?? ['module-inventory'],
      email: values.email ?? `${randomUUID()}@example.invalid`,
      note: 'B5B integration',
    });
    return receipt.receiptId;
  };
  const approve = async (requestId: string) => {
    await publicRepository.updateAccessRequest(requestId, operatorId, { status: 'approved' });
  };
  const agreementInput = (overrides: Record<string, unknown> = {}) => ({
    billingCycle: 'monthly' as const,
    planKey: 'pilot-core',
    addOnKeys: ['module-inventory'],
    agreedTotalMinor: '9000',
    adjustmentReason: 'Approved pilot discount',
    startsAt: new Date(base.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    currentPeriodEndsAt: new Date(base.getTime() + 31 * 24 * 60 * 60 * 1000).toISOString(),
    billingProfile: {
      legalName: 'Integration Clinic', contactName: 'Customer Owner', phone: '+919100000100',
      email: 'owner@example.test', addressLine1: 'Test Road', addressLine2: null,
      city: 'Kochi', state: 'Kerala', postalCode: '682001', gstin: null,
    },
    ...overrides,
  });

  const settledHandoff = async (values: Parameters<typeof createRequest>[0] = {}) => {
    const requestId = await createRequest(values);
    await approve(requestId);
    const agreement = await service.finalizeAgreement(requestId, operatorId, agreementInput());
    await service.recordPayment(agreement.agreement.id, operatorId, {
      amountMinor: '9000', method: 'cash', paidAt: base.toISOString(), idempotencyKey: randomUUID(),
    });
    const issued = await service.issueInvitation(agreement.agreement.id, operatorId);
    return { requestId, agreementId: agreement.agreement.id, invitationId: issued.invitation.id,
      handoff: new URLSearchParams(issued.onboardingPath.split('#')[1]).get('token')! };
  };
  const tableCounts = async () => (await database.query(`
    SELECT (SELECT count(*) FROM users)::text AS users,
      (SELECT count(*) FROM user_email_identities)::text AS email_identities,
      (SELECT count(*) FROM organizations)::text AS organizations,
      (SELECT count(*) FROM memberships)::text AS memberships,
      (SELECT count(*) FROM branches)::text AS branches,
      (SELECT count(*) FROM subscriptions)::text AS subscriptions,
      (SELECT count(*) FROM auth_sessions)::text AS sessions
  `)).rows[0];

  await context.test('populated 022 upgrade preserves completed and outstanding commercial enrollments', async () => {
    const phone = '+919100005022';
    const legacyPassword = 'synthetic legacy password';
    const completed = await settledHandoff({ phone });
    const pending = await settledHandoff();
    // Reproduce the stored result of a pre-023 completed commercial signup.
    const historical = await database.transaction(async client => {
      const user = (await client.query<{ id: string }>(`
        INSERT INTO users (name, phone, password_hash, created_at, updated_at)
        VALUES ('Historical owner', $1, $2, $3, $3) RETURNING id
      `, [phone, await bcrypt.hash(legacyPassword, 4), base])).rows[0]!.id;
      await client.query(`
        INSERT INTO user_email_identities (user_id, display_email, normalized_email, state)
        SELECT $1, email, lower(btrim(email)), 'pending' FROM commercial_access_requests WHERE id=$2
      `, [user, completed.requestId]);
      const organization = (await client.query<{ id: string }>(`
        INSERT INTO organizations (name, type, theme_mode, theme_primary_color, created_at, updated_at)
        VALUES ('Historical company', 'clinic', 'light', '#4F46E5', $1, $1) RETURNING id
      `, [base])).rows[0]!.id;
      await client.query(`
        WITH branch AS (
          INSERT INTO branches (organization_id, name, code, status, timezone, created_at, updated_at)
          VALUES ($1, 'Main', 'main', 'active', 'Asia/Kolkata', $3, $3) RETURNING id
        ), membership AS (
          INSERT INTO memberships (user_id, organization_id, role, status, created_at, updated_at)
          VALUES ($2, $1, 'owner', 'active', $3, $3) RETURNING id
        )
        INSERT INTO membership_branch_assignments (membership_id, branch_id, organization_id)
        SELECT membership.id, branch.id, $1 FROM membership CROSS JOIN branch
      `, [organization, user, base]);
      await client.query(`
        WITH subscription AS (
          INSERT INTO subscriptions (organization_id, plan_id, status, source, starts_at, current_period_ends_at,
            billing_cycle, created_by_user_id, updated_by_user_id, created_at, updated_at)
          SELECT $1, p.id, 'active', 'manual', a.starts_at, a.current_period_ends_at,
            a.billing_cycle, a.finalized_by_user_id, a.finalized_by_user_id, $3, $3
          FROM commercial_agreements a JOIN plans p ON p.key=a.selected_plan_key WHERE a.id=$2
          RETURNING id, starts_at, current_period_ends_at
        )
        INSERT INTO subscription_add_ons (subscription_id, add_on_id, starts_at, ends_at)
        SELECT s.id, ao.id, s.starts_at, s.current_period_ends_at
        FROM subscription s CROSS JOIN add_ons ao WHERE ao.key='module-inventory'
      `, [organization, completed.agreementId, base]);
      await client.query(`
        INSERT INTO organization_billing_profiles (organization_id, agreement_id, legal_name, contact_name, phone,
          email, address_line_1, address_line_2, city, state, postal_code, gstin, created_at, updated_at)
        SELECT $1, id, billing_legal_name, billing_contact_name, billing_phone, billing_email, billing_address_line_1,
          billing_address_line_2, billing_city, billing_state, billing_postal_code, billing_gstin, $3, $3
        FROM commercial_agreements WHERE id=$2
      `, [organization, completed.agreementId, base]);
      await client.query(`
        UPDATE commercial_onboarding_invitations
        SET consumed_at=clock_timestamp(), consumed_user_id=$2, consumed_organization_id=$3 WHERE id=$1
      `, [completed.invitationId, user, organization]);
      await client.query(`
        UPDATE commercial_agreements SET organization_id=$2, status='activated', activated_at=$3, updated_at=$3
        WHERE id=$1
      `, [completed.agreementId, organization, base]);
      await client.query("UPDATE commercial_access_requests SET status='activated',updated_at=$2 WHERE id=$1",
        [completed.requestId, base]);
      await client.query(`
        INSERT INTO commercial_activation_events (agreement_id, actor_user_id, action, details, occurred_at)
        VALUES ($1,$2,'onboarding_completed','{}',$4), ($1,$3,'organization_provisioned','{}',$4),
          ($1,$3,'subscription_activated','{}',$4)
      `, [completed.agreementId, user, operatorId, base]);
      return { user, organization };
    });
    const snapshot = async () => Promise.all([
      'commercial_access_requests', 'commercial_agreements', 'manual_commercial_payments',
      'commercial_onboarding_invitations', 'commercial_access_request_events', 'commercial_activation_events',
      'users', 'organizations', 'branches', 'memberships', 'subscriptions', 'user_email_identities', 'organization_billing_profiles',
      'membership_branch_assignments', 'subscription_add_ons',
    ].map(async table => (await database.query(
      'SELECT to_jsonb(t) AS row FROM public.' + table + ' t ORDER BY to_jsonb(t)::text',
    )).rows));
    const before = await snapshot();
    const ledgerBefore = (await database.query('SELECT * FROM schema_migrations ORDER BY name')).rows;
    await migrate(database);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual((await database.query("SELECT * FROM schema_migrations WHERE name < '023' ORDER BY name")).rows, ledgerBefore);
    assert.deepEqual((await getMigrationStatus(database)).map(({ state }) => state), Array(24).fill('applied'));
    const auth = createAuthService({
      identities: new PostgresIdentityRepository(database, createEntitlementService(commercialRepository, () => base)),
      sessions: createRefreshSessionManager({ repository: new PostgresSessionRepository(database),
        getHashSecret: () => 'synthetic legacy refresh secret' }),
      verifyPassword: bcrypt.compare,
      signAccessToken: () => 'synthetic access',
    });
    const login = await auth.login({ phone, password: legacyPassword });
    assert.equal(login.response.userId, historical.user);
    assert.equal(login.response.organizationId, historical.organization);
    await assert.rejects(service.inspectOnboarding(completed.handoff), /invalid, expired, used, or revoked/);
    await service.inspectOnboarding(pending.handoff);
    await assert.rejects(service.completeOnboarding(pending.handoff, legacyPassword, 'Asia/Kolkata'),
      /invalid, expired, used, or revoked/);
    assert.equal((await service.getAgreement(pending.requestId, operatorId)).agreement.organizationId, null);
    const proof = await requestMailbox(pending.handoff);
    assert.equal((await database.query('SELECT count(*)::text AS count FROM commercial_owner_mailbox_challenges')).rows[0]?.count, '1');
    await service.completeOnboarding(proof, 'synthetic upgraded password', 'Asia/Kolkata');
    assert.equal((await service.getAgreement(pending.requestId, operatorId)).agreement.status, 'activated');
  });

  let mainRequestId = '';
  let mainAgreementId = '';
  await context.test('only approved requests and platform operators can finalize canonical agreements', async () => {
    const pendingId = await createRequest();
    await assert.rejects(
      service.finalizeAgreement(pendingId, operatorId, agreementInput()),
      /Only an approved access request/,
    );
    const rejectedId = await createRequest();
    await publicRepository.updateAccessRequest(rejectedId, operatorId, { status: 'rejected' });
    await assert.rejects(
      service.finalizeAgreement(rejectedId, operatorId, agreementInput()),
      /Only an approved access request/,
    );

    mainRequestId = await createRequest();
    await approve(mainRequestId);
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, tenantAdminId, agreementInput()),
      /Platform operator access required/,
    );
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput({ planKey: 'missing-plan' })),
      /Selected plan is missing/,
    );
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput({
        addOnKeys: ['missing-add-on'],
      })),
      /add-ons are missing/,
    );
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput({
        addOnKeys: ['module-inventory', 'module-inventory'],
      })),
      /Duplicate add-ons/,
    );
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput({
        addOnKeys: ['module-queue'], agreedTotalMinor: '10000', adjustmentReason: null,
      })),
      /overlapping modules/,
    );
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput({
        agreedTotalMinor: '9000', adjustmentReason: null,
      })),
      /adjustment requires a reason/,
    );

    const bundle = await service.finalizeAgreement(mainRequestId, operatorId, agreementInput());
    mainAgreementId = bundle.agreement.id;
    assert.equal(bundle.agreement.listSubtotalMinor, '12500');
    assert.equal(bundle.agreement.agreedTotalMinor, '9000');
    assert.equal(bundle.agreement.status, 'awaiting_payment');
    assert.equal(bundle.agreement.listPricingSnapshot.items.length, 2);
    assert.equal(bundle.agreement.startsAt, agreementInput().startsAt);
    assert.equal(bundle.agreement.currentPeriodEndsAt, agreementInput().currentPeriodEndsAt);
    await assert.rejects(
      service.finalizeAgreement(mainRequestId, operatorId, agreementInput()),
      /agreement already exists/,
    );
  });

  await context.test('manual payments are idempotent, append-oriented, exact-settlement gated, and safely voided', async () => {
    const first = {
      amountMinor: '4000', method: 'upi' as const, reference: 'MANUAL-REF-1',
      paidAt: base.toISOString(), idempotencyKey: randomUUID(),
    };
    await assert.rejects(
      service.recordPayment(mainAgreementId, tenantAdminId, first),
      /Platform operator access required/,
    );
    let bundle = await service.recordPayment(mainAgreementId, operatorId, first);
    assert.equal(bundle.confirmedTotalMinor, '4000');
    assert.equal(bundle.agreement.status, 'awaiting_payment');
    bundle = await service.recordPayment(mainAgreementId, operatorId, first);
    assert.equal(bundle.payments.length, 1);
    await assert.rejects(
      service.recordPayment(mainAgreementId, operatorId, {
        ...first, amountMinor: '4001',
      }),
      /idempotency key was already used/,
    );
    await assert.rejects(
      service.issueInvitation(mainAgreementId, operatorId),
      /exactly settled/,
    );
    await assert.rejects(
      service.recordPayment(mainAgreementId, operatorId, {
        ...first, amountMinor: '6000', idempotencyKey: randomUUID(),
      }),
      /exceed the exact agreed total/,
    );
    bundle = await service.recordPayment(mainAgreementId, operatorId, {
      amountMinor: '5000', method: 'bank_transfer', reference: 'MANUAL-REF-2',
      paidAt: base.toISOString(), idempotencyKey: randomUUID(),
    });
    assert.equal(bundle.confirmedTotalMinor, '9000');
    assert.equal(bundle.agreement.status, 'paid');
    await assert.rejects(
      service.recordPayment(mainAgreementId, operatorId, {
        amountMinor: '1', method: 'cash', reference: null,
        paidAt: base.toISOString(), idempotencyKey: randomUUID(),
      }),
      /exceed the exact agreed total/,
    );

    bundle = await service.voidPayment(
      mainAgreementId,
      bundle.payments[0]!.id,
      operatorId,
      'Duplicate manual entry',
    );
    assert.equal(bundle.confirmedTotalMinor, '5000');
    assert.equal(bundle.agreement.status, 'awaiting_payment');
    assert.equal(bundle.payments[0]?.status, 'void');
    await assert.rejects(
      database.query('DELETE FROM manual_commercial_payments WHERE id = $1', [bundle.payments[1]!.id]),
      /append-only/,
    );
    await assert.rejects(
      database.query('UPDATE manual_commercial_payments SET amount_minor = 1 WHERE id = $1', [bundle.payments[1]!.id]),
      /immutable/,
    );
    bundle = await service.recordPayment(mainAgreementId, operatorId, {
      amountMinor: '4000', method: 'cash', reference: 'Replacement entry',
      paidAt: base.toISOString(), idempotencyKey: randomUUID(),
    });
    assert.equal(bundle.confirmedTotalMinor, '9000');
    assert.equal(bundle.agreement.status, 'paid');
    await database.query("UPDATE add_ons SET status = 'inactive' WHERE key = 'module-inventory'");
    await assert.rejects(
      service.issueInvitation(mainAgreementId, operatorId),
      /no longer available/,
    );
    await database.query("UPDATE add_ons SET status = 'active' WHERE key = 'module-inventory'");
  });

  let activeRawToken = '';
  await context.test('one-time invitations store only hashes and support replacement, revocation, and expiry', async () => {
    const first = await service.issueInvitation(mainAgreementId, operatorId);
    const firstToken = new URLSearchParams(first.onboardingPath.split('#')[1]).get('token');
    assert.ok(firstToken);
    assert.ok(Buffer.byteLength(firstToken, 'utf8') >= 32);
    const stored = await database.query<{ token_hash: string }>(`
      SELECT token_hash FROM commercial_onboarding_invitations
      WHERE agreement_id = $1 ORDER BY created_at DESC LIMIT 1
    `, [mainAgreementId]);
    assert.equal(stored.rows[0]?.token_hash, sha256(firstToken));
    assert.notEqual(stored.rows[0]?.token_hash, firstToken);
    const safeInspection = await service.inspectOnboarding(firstToken);
    assert.equal(safeInspection.businessName.startsWith('Integration Business'), true);
    assert.equal(JSON.stringify(safeInspection).includes(mainAgreementId), false);

    const replacement = await service.issueInvitation(mainAgreementId, operatorId);
    const replacementToken = new URLSearchParams(replacement.onboardingPath.split('#')[1]).get('token');
    assert.ok(replacementToken);
    await assert.rejects(service.inspectOnboarding(firstToken), /invalid, expired, used, or revoked/);
    let bundle = await service.getAgreement(mainRequestId, operatorId);
    const replacementRecord = bundle.invitations.find((invitation) => !invitation.revokedAt)!;
    bundle = await service.revokeInvitation(
      mainAgreementId,
      replacementRecord.id,
      operatorId,
      'Customer requested a replacement',
    );
    assert.equal(bundle.agreement.status, 'paid');
    await assert.rejects(service.inspectOnboarding(replacementToken), /invalid, expired, used, or revoked/);

    const active = await service.issueInvitation(mainAgreementId, operatorId);
    activeRawToken = new URLSearchParams(active.onboardingPath.split('#')[1]).get('token')!;
    await assert.rejects(repository.inspectInvitation(sha256(activeRawToken), new Date(base.getTime() + 4 * 24 * 60 * 60 * 1000)), /expired/);
    await assert.rejects(service.inspectOnboarding('Z'.repeat(43)), /invalid, expired, used, or revoked/);
  });

  await context.test('mailbox failures, cooldown and expired replacements keep provisioning closed', async () => {
    const counts = async () => (await database.query(
      'SELECT (SELECT count(*) FROM users)::text AS users, (SELECT count(*) FROM memberships)::text AS memberships',
    )).rows[0];
    const before = await counts();
    capture.fail = true;
    const generic = service.requestMailboxSetup(activeRawToken);
    await service.awaitPendingDeliveries();
    capture.fail = false;
    assert.deepEqual(service.requestMailboxSetup('Z'.repeat(43)), generic);
    await service.awaitPendingDeliveries();
    const rows = await database.query(`
      SELECT c.id, c.revoked_at FROM commercial_owner_mailbox_challenges c
      JOIN commercial_onboarding_invitations i ON i.id=c.invitation_id WHERE i.token_hash=$1
    `, [sha256(activeRawToken)]);
    assert.equal(rows.rowCount, 1);
    assert.ok(rows.rows[0]?.revoked_at);
    const captured = capture.messages.length;
    service.requestMailboxSetup(activeRawToken);
    await service.awaitPendingDeliveries();
    assert.equal(capture.messages.length, captured);
    await database.query("UPDATE commercial_owner_mailbox_challenges SET created_at = created_at - interval '2 minutes' WHERE id=$1",
      [rows.rows[0]!.id]);

    const expired = await requestMailbox(activeRawToken);
    const hash = sha256(expired);
    await database.query("UPDATE commercial_owner_mailbox_challenges SET created_at=now()-interval '35 minutes', expires_at=now()-interval '5 minutes' WHERE secret_hash=$1", [hash]);
    await assert.rejects(service.inspectMailbox(expired), /invalid, expired, used, or revoked/);
    await assert.rejects(service.completeOnboarding(expired, 'synthetic-password', 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
    const replaced = await requestMailbox(activeRawToken);
    await assert.rejects(service.inspectMailbox(expired), /invalid, expired, used, or revoked/);
    assert.ok((await database.query('SELECT revoked_at FROM commercial_owner_mailbox_challenges WHERE secret_hash=$1', [hash])).rows[0]?.revoked_at);
    await service.inspectMailbox(replaced);
    await assert.rejects(database.query(`
      INSERT INTO commercial_owner_mailbox_challenges (invitation_id, normalized_email, secret_hash, created_at, expires_at)
      SELECT invitation_id, normalized_email, repeat('a', 64), created_at, expires_at
      FROM commercial_owner_mailbox_challenges WHERE secret_hash=$1
    `, [sha256(replaced)]), /duplicate key/);
    await database.query("UPDATE commercial_owner_mailbox_challenges SET created_at=created_at-interval '2 minutes' WHERE secret_hash=$1", [sha256(replaced)]);
    assert.deepEqual(await counts(), before);
  });

  let activatedOrganizationId = '';
  let activatedOwnerId = '';
  let originalOwnerEmail = '';
  await context.test('concurrent redemption provisions exactly one tenant and activates canonical entitlements', async () => {
    const password = 'customer-password-2026';
    const before = (await database.query('SELECT count(*)::text AS count FROM memberships')).rows[0];
    await assert.rejects(service.completeOnboarding(activeRawToken, password, 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
    const mailboxToken = await requestMailbox(activeRawToken);
    const ownerEmail = capture.messages.at(-1)!.to;
    originalOwnerEmail = ownerEmail;
    assert.deepEqual((await database.query('SELECT count(*)::text AS count FROM memberships')).rows[0], before);
    assert.equal((await database.query('SELECT 1 FROM user_email_identities WHERE normalized_email=$1', [ownerEmail])).rowCount, 0);
    const sessionCount = (await database.query('SELECT count(*)::text AS count FROM auth_sessions')).rows[0];
    const results = await Promise.allSettled([
      service.completeOnboarding(mailboxToken, password, 'Asia/Kolkata'),
      service.completeOnboarding(mailboxToken, password, 'Asia/Kolkata'),
    ]);
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.filter(({ status }) => status === 'rejected').length, 1);
    assert.deepEqual((await database.query('SELECT count(*)::text AS count FROM auth_sessions')).rows[0], sessionCount);
    await assert.rejects(service.inspectMailbox(mailboxToken), /invalid, expired, used, or revoked/);
    await assert.rejects(
      service.inspectOnboarding(activeRawToken),
      /invalid, expired, used, or revoked/,
    );

    const agreement = await database.query<{ organization_id: string; status: string }>(`
      SELECT organization_id, status FROM commercial_agreements WHERE id = $1
    `, [mainAgreementId]);
    activatedOrganizationId = agreement.rows[0]!.organization_id;
    assert.equal(agreement.rows[0]?.status, 'activated');
    const request = await database.query<{ status: string }>(`
      SELECT status FROM commercial_access_requests WHERE id = $1
    `, [mainRequestId]);
    assert.equal(request.rows[0]?.status, 'activated');
    const consumed = await database.query<{ count: string }>(`
      SELECT COUNT(*)::text AS count FROM commercial_onboarding_invitations
      WHERE agreement_id = $1 AND consumed_at IS NOT NULL
    `, [mainAgreementId]);
    assert.equal(consumed.rows[0]?.count, '1');
    const counts = await database.query<{
      users: string; organizations: string; branches: string; memberships: string;
      assignments: string; profiles: string; subscriptions: string; add_ons: string;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.organization_id = $1)::text AS users,
        (SELECT COUNT(*) FROM organizations WHERE id = $1)::text AS organizations,
        (SELECT COUNT(*) FROM branches WHERE organization_id = $1)::text AS branches,
        (SELECT COUNT(*) FROM memberships WHERE organization_id = $1)::text AS memberships,
        (SELECT COUNT(*) FROM membership_branch_assignments WHERE organization_id = $1)::text AS assignments,
        (SELECT COUNT(*) FROM organization_billing_profiles WHERE organization_id = $1)::text AS profiles,
        (SELECT COUNT(*) FROM subscriptions WHERE organization_id = $1)::text AS subscriptions,
        (SELECT COUNT(*) FROM subscription_add_ons sa JOIN subscriptions s ON s.id = sa.subscription_id WHERE s.organization_id = $1)::text AS add_ons
    `, [activatedOrganizationId]);
    assert.deepEqual(counts.rows[0], {
      users: '1', organizations: '1', branches: '1', memberships: '1',
      assignments: '1', profiles: '1', subscriptions: '1', add_ons: '1',
    });
    const identity = await database.query<{
      phone: string | null; contact_phone: string; password_hash: string; platform_role: string | null; role: string; timezone: string;
    }>(`
      SELECT u.phone, u.contact_phone, u.password_hash, u.platform_role, m.role, b.timezone
      FROM users u JOIN memberships m ON m.user_id = u.id
      JOIN membership_branch_assignments mba ON mba.membership_id = m.id
      JOIN branches b ON b.id = mba.branch_id
      WHERE m.organization_id = $1
    `, [activatedOrganizationId]);
    assert.equal(identity.rows[0]?.platform_role, null);
    assert.equal(identity.rows[0]?.phone, null);
    assert.match(identity.rows[0]!.contact_phone, /^\+91/);
    const mailbox = (await database.query('SELECT normalized_email, state FROM user_email_identities WHERE normalized_email=$1', [ownerEmail])).rows[0];
    assert.deepEqual(mailbox, { normalized_email: ownerEmail, state: 'verified' });
    assert.equal(identity.rows[0]?.role, 'owner');
    assert.equal(identity.rows[0]?.timezone, 'Asia/Kolkata');
    assert.notEqual(identity.rows[0]?.password_hash, password);
    assert.equal(await bcrypt.compare(password, identity.rows[0]!.password_hash), true);

    const subscriptionState = await database.query<{
      plan_key: string | null;
      billing_cycle: string;
      source: string;
      starts_at: Date;
      current_period_ends_at: Date;
      add_on_keys: string[];
    }>(`
      SELECT p.key AS plan_key, s.billing_cycle, s.source, s.starts_at,
        s.current_period_ends_at,
        ARRAY(
          SELECT ao.key FROM subscription_add_ons sa
          JOIN add_ons ao ON ao.id = sa.add_on_id
          WHERE sa.subscription_id = s.id ORDER BY ao.key
        ) AS add_on_keys
      FROM subscriptions s
      LEFT JOIN plans p ON p.id = s.plan_id
      WHERE s.organization_id = $1
    `, [activatedOrganizationId]);
    assert.equal(subscriptionState.rows[0]?.plan_key, 'pilot-core');
    assert.equal(subscriptionState.rows[0]?.billing_cycle, 'monthly');
    assert.equal(subscriptionState.rows[0]?.source, 'manual');
    assert.equal(subscriptionState.rows[0]?.starts_at.toISOString(), agreementInput().startsAt);
    assert.equal(
      subscriptionState.rows[0]?.current_period_ends_at.toISOString(),
      agreementInput().currentPeriodEndsAt,
    );
    assert.deepEqual(subscriptionState.rows[0]?.add_on_keys, ['module-inventory']);

    const entitlementService = createEntitlementService(commercialRepository, () => base);
    const effective = await entitlementService.getEffective(activatedOrganizationId);
    assert.equal(effective.subscription?.status, 'active');
    assert.equal(effective.subscription?.source, 'manual');
    assert.equal(effective.modules.find(({ key }) => key === 'queue')?.enabled, true);
    assert.equal(effective.modules.find(({ key }) => key === 'inventory')?.enabled, true);
    assert.equal(effective.modules.find(({ key }) => key === 'ledger')?.enabled, false);
    const expired = await createEntitlementService(
      commercialRepository,
      () => new Date(agreementInput().currentPeriodEndsAt),
    ).getEffective(activatedOrganizationId);
    assert.equal(expired.subscription?.status, 'expired');
    assert.equal(expired.modules.every(({ enabled }) => !enabled), true);

    const identities = new PostgresIdentityRepository(database, entitlementService);
    const sessions = createRefreshSessionManager({
      repository: new PostgresSessionRepository(database),
      getHashSecret: () => 'integration-refresh-secret-which-is-not-production',
    });
    const auth = createAuthService({
      identities,
      sessions,
      verifyPassword: bcrypt.compare,
      signAccessToken: () => 'test-access-token',
    });
    await assert.rejects(auth.login({ phone: identity.rows[0]!.contact_phone, password }), /Invalid credentials/);
    const login = await auth.login({ identifier: ownerEmail, password });
    assert.equal(login.response.organizationId, activatedOrganizationId);
    activatedOwnerId = login.response.userId;
    assert.equal(login.response.platformOperator, false);
    const refreshed = await auth.refresh(login.refreshCredential);
    assert.equal(refreshed.response.organizationId, activatedOrganizationId);
  });

  await context.test('concurrent issuance and parent replacement or revocation close outstanding mailbox proof', async () => {
    const invitation = await settledHandoff();
    const before = capture.messages.length;
    service.requestMailboxSetup(invitation.handoff);
    service.requestMailboxSetup(invitation.handoff);
    await service.awaitPendingDeliveries();
    const issued = capture.messages.slice(before);
    assert.equal(issued.length, 1);
    const first = new URLSearchParams(new URL(issued[0]!.url).hash.slice(1)).get('mailbox')!;
    const count = (await database.query('SELECT count(*)::text AS count FROM commercial_owner_mailbox_challenges WHERE invitation_id=$1',
      [invitation.invitationId])).rows[0]?.count;
    assert.equal(count, '1');
    const replacement = await service.issueInvitation(invitation.agreementId, operatorId);
    await assert.rejects(service.inspectMailbox(first), /invalid, expired, used, or revoked/);
    await assert.rejects(service.completeOnboarding(first, 'synthetic-password', 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
    assert.ok((await database.query('SELECT revoked_at FROM commercial_owner_mailbox_challenges WHERE secret_hash=$1', [sha256(first)])).rows[0]?.revoked_at);

    const newHandoff = new URLSearchParams(replacement.onboardingPath.split('#')[1]).get('token')!;
    service.requestMailboxSetup(newHandoff);
    await service.awaitPendingDeliveries();
    assert.equal(capture.messages.length, before + 1, 'replacement must retain the destination cooldown');
    await database.query("UPDATE commercial_owner_mailbox_challenges SET created_at=created_at-interval '2 minutes' WHERE secret_hash=$1", [sha256(first)]);
    const second = await requestMailbox(newHandoff);
    await service.revokeInvitation(invitation.agreementId, replacement.invitation.id, operatorId, 'Synthetic operator revocation');
    await assert.rejects(service.inspectMailbox(second), /invalid, expired, used, or revoked/);
    await assert.rejects(service.completeOnboarding(second, 'synthetic-password', 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
    assert.ok((await database.query('SELECT revoked_at FROM commercial_owner_mailbox_challenges WHERE secret_hash=$1', [sha256(second)])).rows[0]?.revoked_at);
  });

  await context.test('count-only recovery accepts populated enrollment history and later mailbox replacement', async () => {
    assert.ok(activatedOwnerId && originalOwnerEmail);
    const expiredInvite = await settledHandoff();
    const expired = await requestMailbox(expiredInvite.handoff);
    await database.query(`
      UPDATE commercial_owner_mailbox_challenges
      SET created_at=clock_timestamp()-interval '40 minutes', expires_at=clock_timestamp()-interval '10 minutes'
      WHERE secret_hash=$1
    `, [sha256(expired)]);
    await assert.rejects(service.inspectMailbox(expired), /invalid, expired, used, or revoked/);
    const states = (await database.query(`
      SELECT count(*) FILTER (WHERE c.consumed_at IS NOT NULL)::int AS consumed,
        count(*) FILTER (WHERE c.revoked_at IS NOT NULL AND i.revoked_at IS NULL)::int AS replaced,
        count(*) FILTER (WHERE c.expires_at <= clock_timestamp() AND c.revoked_at IS NULL AND c.consumed_at IS NULL)::int AS expired,
        count(*) FILTER (WHERE c.revoked_at IS NOT NULL AND i.revoked_at IS NOT NULL)::int AS parent_revoked
      FROM commercial_owner_mailbox_challenges c JOIN commercial_onboarding_invitations i ON i.id=c.invitation_id
    `)).rows[0]!;
    for (const count of Object.values(states)) assert.ok(count > 0);
    const initial = await verifyRestoredDatabase(database);
    assert.equal(initial.integrity.invalid_owner_mailbox_links, '0');

    const identity = new IdentityAccountService(database, capture);
    const replacement = 'replaced-workspace-owner@example.invalid';
    await identity.proposeEmail(activatedOwnerId, replacement);
    await identity.verifyEmail(capture.token('email_verification'));
    const original = (await database.query(`
      SELECT id,state,verified_at FROM user_email_identities WHERE user_id=$1 AND normalized_email=$2
    `, [activatedOwnerId, originalOwnerEmail])).rows[0]!;
    assert.equal(original.state, 'replaced');
    assert.ok(original.verified_at);
    assert.equal((await identity.emailState(activatedOwnerId)).verified, replacement);

    const proof = await verifyRestoredDatabase(database);
    assert.equal(proof.integrity.invalid_owner_mailbox_links, '0');
    assert.equal(proof.counts.commercial_owner_mailbox_challenges, initial.counts.commercial_owner_mailbox_challenges);
    for (const privateValue of [originalOwnerEmail, replacement, expired, sha256(expired)]) {
      assert.equal(JSON.stringify(proof).includes(privateValue), false);
    }
    await database.query('UPDATE user_email_identities SET verified_at=NULL WHERE id=$1', [original.id]);
    try { await assert.rejects(() => verifyRestoredDatabase(database), /integrity failures/); }
    finally { await database.query('UPDATE user_email_identities SET verified_at=$2 WHERE id=$1', [original.id, original.verified_at]); }
    await database.query('UPDATE commercial_owner_mailbox_challenges SET expires_at=expires_at+interval \'8 days\' WHERE secret_hash=$1', [sha256(expired)]);
    try { await assert.rejects(() => verifyRestoredDatabase(database), /integrity failures/); }
    finally {
      await database.query('UPDATE commercial_owner_mailbox_challenges SET expires_at=expires_at-interval \'8 days\' WHERE secret_hash=$1', [sha256(expired)]);
    }
    await verifyRestoredDatabase(database);
  });

  await context.test('tenant billing is organization-scoped and exposes only factual commercial records', async () => {
    const summary = await repository.getCustomerCommercialSummary(activatedOrganizationId);
    assert.equal(summary?.agreement.agreedTotalMinor, '9000');
    assert.equal(summary?.payments.filter(({ status }) => status === 'confirmed').length, 2);
    assert.equal(summary?.billingProfile.legalName, 'Integration Clinic');
    assert.equal(JSON.stringify(summary).includes(operatorId), false);
    assert.equal(await repository.getCustomerCommercialSummary(randomUUID()), null);
  });

  await context.test('existing phone conflicts fail closed without silently linking an identity', async () => {
    const requestId = await createRequest({ phone: '+919000000002', planKey: 'pilot-core', addOnKeys: [] });
    await approve(requestId);
    const agreement = await service.finalizeAgreement(requestId, operatorId, agreementInput({
      addOnKeys: [], agreedTotalMinor: '0', adjustmentReason: 'Complimentary reviewed pilot',
      billingProfile: { ...agreementInput().billingProfile, phone: '+919000000002' },
    }));
    const invitation = await service.issueInvitation(agreement.agreement.id, operatorId);
    const rawToken = new URLSearchParams(invitation.onboardingPath.split('#')[1]).get('token')!;
    await assert.rejects(
      service.completeOnboarding(await requestMailbox(rawToken), 'existing-user-password', 'Asia/Kolkata'),
      /phone already belongs to an EkaVio user/,
    );
    const unchanged = await service.getAgreement(requestId, operatorId);
    assert.equal(unchanged.agreement.organizationId, null);
    assert.equal(unchanged.agreement.status, 'onboarding_pending');
  });

  await context.test('a normalized mailbox conflict leaves the existing identity and agreement untouched', async () => {
    const mailbox = 'occupied-owner@example.invalid';
    await database.query("INSERT INTO user_email_identities(user_id,display_email,normalized_email,state,verified_at) VALUES($1,$2,$2,'verified',now())", [tenantAdminId, mailbox]);
    const requestId = await createRequest({ email: mailbox.toUpperCase() });
    await approve(requestId);
    const agreement = await service.finalizeAgreement(requestId, operatorId, agreementInput({
      agreedTotalMinor: '0', adjustmentReason: 'Complimentary conflict test',
    }));
    const invitation = await service.issueInvitation(agreement.agreement.id, operatorId);
    const handoff = new URLSearchParams(invitation.onboardingPath.split('#')[1]).get('token')!;
    const token = await requestMailbox(handoff);
    assert.equal(capture.messages.at(-1)?.to, mailbox);
    const before = await tableCounts();
    await assert.rejects(service.completeOnboarding(token, 'existing-owner-test-password', 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
    assert.equal((await service.getAgreement(requestId, operatorId)).agreement.organizationId, null);
    assert.equal((await database.query('SELECT user_id FROM user_email_identities WHERE normalized_email=$1', [mailbox])).rows[0]?.user_id, tenantAdminId);
    assert.equal((await database.query('SELECT password_hash FROM users WHERE id=$1', [tenantAdminId])).rows[0]?.password_hash, null);
    await service.inspectMailbox(token);
    assert.deepEqual(await tableCounts(), before);
  });

  const seedHistoricalRequest = async (storedEmail: string | null) => {
    const template = await createRequest();
    const inserted = await database.query<{ id: string }>(`
      INSERT INTO commercial_access_requests (
        business_name, business_type, contact_name, contact_phone, normalized_phone, email,
        billing_cycle, selected_plan_key, selected_add_on_keys, currency, subtotal_minor,
        pricing_mode, pricing_snapshot, status
      )
      SELECT business_name, business_type, contact_name, contact_phone, normalized_phone, $2,
        billing_cycle, selected_plan_key, selected_add_on_keys, currency, subtotal_minor,
        pricing_mode, pricing_snapshot, 'approved'
      FROM commercial_access_requests WHERE id=$1 RETURNING id
    `, [template, storedEmail]);
    return inserted.rows[0].id;
  };

  await context.test('historical approved requests cannot finalize without a valid owner mailbox even with a billing email', async () => {
    for (const storedEmail of [null, 'not-an-email']) {
      const requestId = await seedHistoricalRequest(storedEmail);
      const requestBefore = await publicRepository.getAccessRequest(requestId);
      assert.equal(requestBefore?.email, storedEmail);
      assert.equal(requestBefore?.status, 'approved');
      const readCounts = async () => (await database.query(`
        SELECT (SELECT count(*) FROM commercial_agreements) AS agreements,
               (SELECT count(*) FROM commercial_activation_events) AS events,
               (SELECT count(*) FROM commercial_access_request_events) AS request_events
      `)).rows[0];
      const before = await readCounts();
      await assert.rejects(service.finalizeAgreement(requestId, tenantAdminId, agreementInput()), /Platform operator access required/);
      await assert.rejects(service.finalizeAgreement(requestId, operatorId, agreementInput()), /valid owner enrollment email is required.*corrected access request/);
      assert.deepEqual(await readCounts(), before);
      assert.deepEqual(await publicRepository.getAccessRequest(requestId), requestBefore);
    }
  });

  await context.test('historical finalized agreement, settlement and invitation remain readable after owner mailbox issue', async () => {
    const requestId = await seedHistoricalRequest(null);
    // Seed the old persisted shapes without editing immutable intake or payment records.
    const inserted = await database.query<{ id: string }>(`
      INSERT INTO commercial_agreements (
        access_request_id, currency, billing_cycle, selected_plan_key, selected_add_on_keys,
        list_subtotal_minor, list_pricing_snapshot, agreed_total_minor, adjustment_reason,
        starts_at, current_period_ends_at, status, billing_legal_name, billing_contact_name,
        billing_phone, finalized_by_user_id
      )
      SELECT id, currency, billing_cycle, selected_plan_key, selected_add_on_keys,
        subtotal_minor, pricing_snapshot, 9000, 'Historical discount',
        $3::timestamptz, $3::timestamptz + INTERVAL '30 days', 'awaiting_payment',
        business_name, contact_name, normalized_phone, $2
      FROM commercial_access_requests WHERE id=$1 RETURNING id
    `, [requestId, operatorId, base]);
    const agreementId = inserted.rows[0].id;
    await service.recordPayment(agreementId, operatorId, {
      amountMinor: '9000', method: 'cash', paidAt: base.toISOString(), idempotencyKey: randomUUID(),
    });
    await database.transaction(async client => {
      await client.query(`
        INSERT INTO commercial_onboarding_invitations (agreement_id, token_hash, expires_at, created_by_user_id)
        VALUES ($1, $2, NOW() + INTERVAL '1 day', $3)
      `, [agreementId, sha256(randomUUID()), operatorId]);
      await client.query("UPDATE commercial_agreements SET status='onboarding_pending' WHERE id=$1", [agreementId]);
    });
    const before = await service.getAgreement(requestId, operatorId);
    assert.equal(before.settlementSatisfied, true);
    assert.equal(before.invitations.length, 1);
    assert.equal((await publicRepository.getAccessRequest(requestId))?.email, null);
    await assert.rejects(service.issueInvitation(agreementId, operatorId), /approved owner email is required/);
    assert.deepEqual(await service.getAgreement(requestId, operatorId), before);
  });

  await context.test('a mid-transaction identity conflict rolls back every provisioning write', async () => {
    const requestId = await createRequest({ planKey: 'pilot-core', addOnKeys: [] });
    await approve(requestId);
    const agreement = await service.finalizeAgreement(requestId, operatorId, agreementInput({
      addOnKeys: [], agreedTotalMinor: '0', adjustmentReason: 'Complimentary rollback test',
      billingProfile: { ...agreementInput().billingProfile, phone: '+919100009999' },
    }));
    const invitation = await service.issueInvitation(agreement.agreement.id, operatorId);
    const rawToken = new URLSearchParams(invitation.onboardingPath.split('#')[1]).get('token')!;
    const before = await tableCounts();
    const mailbox = await requestMailbox(rawToken);
    await assert.rejects(repository.completeOnboarding({
      mailboxHash: sha256(mailbox),
      passwordHash: await bcrypt.hash('rollback-password', 4),
      timezone: 'Asia/Kolkata',
      now: base,
      legacyIds: {
        user: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        organization: 'cccccccccccccccccccccccc',
        branch: 'dddddddddddddddddddddddd',
        membership: 'eeeeeeeeeeeeeeeeeeeeeeee',
      },
    }));
    assert.deepEqual(await tableCounts(), before);
    const unchanged = await service.getAgreement(requestId, operatorId);
    assert.equal(unchanged.agreement.organizationId, null);
    assert.equal(unchanged.agreement.status, 'onboarding_pending');
    assert.equal(unchanged.invitations[0]?.consumedAt, null);
    await service.inspectMailbox(mailbox);
  });

  await context.test('missing and zero branch grants roll back owner onboarding; restoring the grant permits one Main branch', async () => {
    const invitation = await settledHandoff({ email: `${randomUUID()}@example.invalid` });
    const proof = await requestMailbox(invitation.handoff);
    const grant = (await database.query<{ plan_id: string; value: number }>(`
      SELECT l.plan_id, l.value FROM plan_limits l JOIN plans p ON p.id=l.plan_id
      WHERE p.key='pilot-core' AND l.limit_key='branches'
    `)).rows[0];
    assert.ok(grant);
    assert.equal(grant.value, 1);

    const provisioningState = async () => ({
      counts: await tableCounts(),
      related: (await database.query(`
        SELECT
          (SELECT count(*) FROM membership_branch_assignments)::text AS assignments,
          (SELECT count(*) FROM organization_billing_profiles)::text AS profiles,
          (SELECT count(*) FROM subscription_add_ons)::text AS add_ons,
          (SELECT count(*) FROM commercial_access_request_events)::text AS request_events,
          (SELECT count(*) FROM commercial_activation_events)::text AS activation_events
      `)).rows[0],
      enrollment: (await database.query(`
        SELECT r.status AS request_status, a.status AS agreement_status,
          a.organization_id, a.activated_at, i.consumed_at AS invitation_consumed_at,
          i.consumed_user_id, i.consumed_organization_id,
          c.consumed_at AS proof_consumed_at, c.revoked_at AS proof_revoked_at
        FROM commercial_agreements a
        JOIN commercial_access_requests r ON r.id=a.access_request_id
        JOIN commercial_onboarding_invitations i ON i.agreement_id=a.id
        JOIN commercial_owner_mailbox_challenges c ON c.invitation_id=i.id
        WHERE a.id=$1 AND i.id=$2 AND c.secret_hash=$3
      `, [invitation.agreementId, invitation.invitationId, sha256(proof)])).rows[0],
    });
    const before = await provisioningState();
    assert.ok(before.enrollment);
    assert.deepEqual(before.enrollment, {
      request_status: 'approved', agreement_status: 'onboarding_pending',
      organization_id: null, activated_at: null, invitation_consumed_at: null,
      consumed_user_id: null, consumed_organization_id: null,
      proof_consumed_at: null, proof_revoked_at: null,
    });
    const denied = { message: 'Organization branch capacity is not available', statusCode: 409 };
    const complete = () => service.completeOnboarding(proof, 'synthetic-password', 'Asia/Kolkata');

    // Modify only this disposable integration database's canonical test grant.
    // Restore the exact original row even if an assertion fails.
    try {
      const removed = await database.query(
        "DELETE FROM plan_limits WHERE plan_id=$1 AND limit_key='branches'", [grant.plan_id],
      );
      assert.equal(removed.rowCount, 1);
      await assert.rejects(complete(), denied);
      assert.deepEqual(await provisioningState(), before);
      await service.inspectMailbox(proof);

      await database.query(
        "INSERT INTO plan_limits(plan_id,limit_key,value) VALUES($1,'branches',0)", [grant.plan_id],
      );
      await assert.rejects(complete(), denied);
      assert.deepEqual(await provisioningState(), before);
      await service.inspectMailbox(proof);
    } finally {
      await database.query(`
        INSERT INTO plan_limits(plan_id,limit_key,value) VALUES($1,'branches',$2)
        ON CONFLICT (plan_id,limit_key) DO UPDATE SET value=excluded.value
      `, [grant.plan_id, grant.value]);
    }
    assert.deepEqual((await database.query(
      "SELECT plan_id,value FROM plan_limits WHERE plan_id=$1 AND limit_key='branches'", [grant.plan_id],
    )).rows, [grant]);

    await complete();
    const activated = await service.getAgreement(invitation.requestId, operatorId);
    assert.equal(activated.agreement.status, 'activated');
    const organizationId = activated.agreement.organizationId;
    assert.ok(organizationId);
    const owned = (await database.query(`
      SELECT
        (SELECT count(*) FROM branches WHERE organization_id=$1)::int AS branches,
        (SELECT count(*) FROM branches WHERE organization_id=$1 AND name='Main' AND code='main' AND status='active')::int AS main,
        (SELECT count(*) FROM memberships WHERE organization_id=$1 AND role='owner' AND status='active')::int AS owners,
        (SELECT count(*) FROM membership_branch_assignments a JOIN memberships m ON m.id=a.membership_id
          JOIN branches b ON b.id=a.branch_id WHERE a.organization_id=$1 AND m.organization_id=$1 AND b.organization_id=$1
          AND m.role='owner' AND m.status='active' AND b.code='main' AND b.status='active')::int AS owner_assignments
    `, [organizationId])).rows[0];
    assert.deepEqual(owned, { branches: 1, main: 1, owners: 1, owner_assignments: 1 });
    const after = await provisioningState();
    assert.ok(after.enrollment?.invitation_consumed_at);
    assert.ok(after.enrollment?.proof_consumed_at);
    assert.equal(after.enrollment?.organization_id, organizationId);
    assert.equal(after.enrollment?.request_status, 'activated');
    await assert.rejects(complete(), /invalid, expired, used, or revoked/);
    assert.deepEqual(await provisioningState(), after);
  });

  await context.test('proof expiry during final provisioning rolls back the enrollment', async () => {
    const invitation = await settledHandoff();
    const proof = await requestMailbox(invitation.handoff);
    const before = await tableCounts();
    // Let the proof survive initial validation, then expire it after provisioning writes begin.
    // The test-only trigger and any effects are confined to this disposable fixture DB.
    await database.query(`
      CREATE FUNCTION test_expire_mailbox_before_subscription() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE commercial_owner_mailbox_challenges SET expires_at=clock_timestamp()+interval '50 milliseconds'
        WHERE id=(SELECT c.id FROM commercial_owner_mailbox_challenges c
          JOIN commercial_onboarding_invitations i ON i.id=c.invitation_id
          WHERE i.agreement_id=TG_ARGV[0]::uuid AND c.revoked_at IS NULL AND c.consumed_at IS NULL);
        PERFORM pg_sleep(0.1);
        RETURN NEW;
      END $$;
    `);
    try {
      assert.match(invitation.agreementId, /^[a-f0-9-]{36}$/);
      await database.query(`CREATE TRIGGER test_expire_mailbox BEFORE INSERT ON subscriptions
        FOR EACH ROW EXECUTE FUNCTION test_expire_mailbox_before_subscription('${invitation.agreementId}')`);
      try {
        await assert.rejects(service.completeOnboarding(proof, 'synthetic-password', 'Asia/Kolkata'), /invalid, expired, used, or revoked/);
      } finally {
        await database.query('DROP TRIGGER test_expire_mailbox ON subscriptions');
      }
    } finally {
      await database.query('DROP FUNCTION test_expire_mailbox_before_subscription()');
    }
    assert.deepEqual(await tableCounts(), before);
    const unchanged = await service.getAgreement(invitation.requestId, operatorId);
    assert.equal(unchanged.agreement.status, 'onboarding_pending');
    assert.equal(unchanged.agreement.organizationId, null);
    assert.equal(unchanged.invitations[0]?.consumedAt, null);
    await service.inspectMailbox(proof);
  });

  await context.test('append-only activation audit contains each material action without token or password data', async () => {
    const events = await database.query<{ action: string; details: unknown }>(`
      SELECT action, details FROM commercial_activation_events
      WHERE agreement_id = $1 ORDER BY occurred_at, id
    `, [mainAgreementId]);
    for (const action of [
      'agreement_finalized', 'payment_recorded', 'payment_voided', 'invitation_created',
      'invitation_replaced', 'invitation_revoked', 'onboarding_completed',
      'organization_provisioned', 'subscription_activated',
    ]) assert.ok(events.rows.some((event) => event.action === action), action);
    const serialized = JSON.stringify(events.rows);
    assert.equal(serialized.includes(activeRawToken), false);
    assert.equal(serialized.includes('customer-password-2026'), false);
    await assert.rejects(
      database.query('DELETE FROM commercial_activation_events WHERE agreement_id = $1', [mainAgreementId]),
      /append-only/,
    );
  });
});
