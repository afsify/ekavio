import type { PostgresDatabase } from './database.js';
import { getMigrationStatus } from './migrations.js';

// Keep this independent of the restored CHECK definition. It is the 022 contract.
const contactPhonePattern = String.raw`^\+[1-9][0-9]{6,14}$`;

const requiredTables = Object.freeze({
  identity: [
    'users',
    'parent_organizations',
    'organizations',
    'branches',
    'memberships',
    'membership_branch_assignments',
  ],
  commercial: [
    'module_definitions',
    'plans',
    'add_ons',
    'subscriptions',
    'subscription_add_ons',
    'entitlement_overrides',
    'commercial_agreements',
    'manual_commercial_payments',
    'commercial_renewals',
    'manual_renewal_payments',
  ],
  operational: [
    'customers',
    'services',
    'appointments',
    'queue_sessions',
    'queue_tokens',
    'attendance_records',
    'customer_due_entries',
    'inventory_items',
    'stock_locations',
    'stock_balances',
    'stock_movements',
  ],
  audit: ['audit_events'],
  account: ['auth_sessions', 'user_email_identities', 'user_preferences', 'staff_invitations',
    'staff_invitation_branches', 'identity_challenges', 'account_security_events'],
  administration: ['organization_profiles', 'organization_roles', 'organization_role_permissions',
    'organization_admin_events'],
  fields: ['custom_field_definitions', 'custom_field_options', 'custom_field_entities',
    'custom_field_values', 'custom_field_creation_requests', 'custom_field_selected_options',
    'form_layouts', 'form_sections', 'form_placements', 'field_admin_events'],
  analytics: ['dashboard_preferences', 'notification_preferences', 'user_notifications', 'report_export_events'],
  crm: ['crm_pipeline_stages', 'crm_leads', 'crm_follow_ups', 'crm_activity_events', 'crm_admin_events'],
  purchasing: ['suppliers', 'purchase_orders', 'purchase_order_lines', 'purchase_receipts',
    'purchase_receipt_lines', 'purchasing_activity_events'],
  hr: ['hr_leave_types', 'hr_work_calendars', 'hr_calendar_days', 'hr_shift_templates',
    'hr_leave_requests', 'hr_shift_assignments', 'hr_events', 'hr_leave_decisions', 'hr_commands'],
  tasks: ['work_tasks', 'work_task_events', 'work_task_commands'],
  commercialHistory: ['commercial_access_requests', 'commercial_access_request_events',
    'commercial_onboarding_invitations', 'commercial_owner_mailbox_challenges', 'organization_billing_profiles', 'commercial_activation_events',
    'commercial_renewal_events', 'public_offer_pricing', 'public_offer_pricing_events',
    'plan_modules', 'plan_limits', 'add_on_modules', 'add_on_limit_adjustments'],
  authority: ['commercial_runtime_authority', 'operational_runtime_authority', 'final_runtime_authority',
    'legacy_audit_migration_dispositions'],
} as const);

const expectedMigrations = Object.freeze([
  '001_shared_core.sql',
  '002_auth_session_compatibility.sql',
  '003_commercial_runtime_authority.sql',
  '004_operational_queue_foundation.sql',
  '005_operational_runtime_authority.sql',
  '006_public_commercial_intake.sql',
  '007_manual_commercial_activation.sql',
  '008_manual_subscription_renewals.sql',
  '009_attendance_runtime_authority.sql',
  '010_customer_dues_runtime_authority.sql',
  '011_inventory_runtime_authority.sql',
  '012_corporate_audit_runtime_authority.sql',
  '013_identity_email_recovery.sql',
  '014_organization_rbac.sql',
  '015_dynamic_fields.sql',
  '016_analytics_notifications.sql',
  '017_public_commercial_experience.sql',
  '018_crm_followups.sql',
  '019_suppliers_purchasing.sql',
  '020_hr_plus.sql',
  '021_work_tasks.sql',
  '022_email_first_identity.sql',
  '023_commercial_owner_mailbox_enrollment.sql',
  '024_staff_mailbox_enrollment.sql',
] as const);

const identifier = (value: string): string => `"${value.replaceAll('"', '""')}"`;

const countRows = async (database: PostgresDatabase, table: string): Promise<string> => {
  const result = await database.query<{ count: string }>(
    `SELECT COUNT(*)::TEXT AS count FROM ${identifier(table)}`,
  );
  return result.rows[0]?.count ?? '0';
};

const countIntegrityFailures = async (
  database: PostgresDatabase,
  sql: string,
  parameters: readonly unknown[] = [],
): Promise<string> => {
  const result = await database.query<{ count: string }>(sql, parameters);
  return result.rows[0]?.count ?? '0';
};

export interface RestoreIntegrityReport {
  status: 'verified';
  coverage: { contractVersion: string; reviewedThrough: string; additionalMigrations: string[] };
  migrations: { applied: number; expected: number; names: string[] };
  counts: Record<string, string>;
  integrity: Record<string, string>;
}

const verifySnapshot = async (
  database: PostgresDatabase,
  migrationsDirectory?: string,
): Promise<RestoreIntegrityReport> => {
  const migrations = await getMigrationStatus(database, migrationsDirectory);
  const names = migrations.map(({ name }) => name);
  if (
    migrations.some(({ state }) => state !== 'applied') ||
    names.length < expectedMigrations.length ||
    expectedMigrations.some((name, index) => names[index] !== name)
  ) {
    throw new Error('Restored database must include applied checksums 001 through 024 and zero pending migrations');
  }

  const tables = Object.values(requiredTables).flat();
  for (const table of tables) {
    const result = await database.query<{ relation: string | null }>(
      'SELECT to_regclass($1) AS relation',
      [`public.${table}`],
    );
    if (result.rows[0]?.relation !== table) {
      throw new Error(`Restored database is missing required table: ${table}`);
    }
  }

  const counts: Record<string, string> = {};
  // Include canonical history/configuration tables as well as the minimum
  // required domain set. Schema names/counts are safe; record contents are not.
  const catalogue = await database.query<{ name: string }>(`
    SELECT r.relname AS name FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace
    WHERE n.nspname='public' AND r.relkind IN ('r','p') ORDER BY r.relname
  `);
  for (const { name } of catalogue.rows) counts[name] = await countRows(database, name);
  const integrity: Record<string, string> = {
    missing_nullable_phone_columns: await countIntegrityFailures(database, `
      SELECT (2 - count(*))::text AS count FROM information_schema.columns
      WHERE table_schema='public' AND table_name='users' AND column_name IN ('phone','contact_phone')
        AND data_type='text' AND is_nullable='YES'
    `),
    email_only_users_without_verified_identity: await countIntegrityFailures(database, `
      SELECT COUNT(*)::text AS count FROM users u WHERE u.phone IS NULL AND NOT EXISTS (
        SELECT 1 FROM user_email_identities e WHERE e.user_id=u.id AND e.state='verified'
      )
    `),
    membership_orphans: await countIntegrityFailures(database, `
      SELECT COUNT(*)::TEXT AS count
      FROM memberships membership
      LEFT JOIN users user_record ON user_record.id = membership.user_id
      LEFT JOIN organizations organization ON organization.id = membership.organization_id
      WHERE user_record.id IS NULL OR organization.id IS NULL
    `),
    branch_orphans: await countIntegrityFailures(database, `
      SELECT COUNT(*)::TEXT AS count
      FROM branches branch
      LEFT JOIN organizations organization ON organization.id = branch.organization_id
      WHERE organization.id IS NULL
    `),
    subscription_orphans: await countIntegrityFailures(database, `
      SELECT COUNT(*)::TEXT AS count
      FROM subscriptions subscription
      LEFT JOIN organizations organization ON organization.id = subscription.organization_id
      LEFT JOIN plans plan ON plan.id = subscription.plan_id
      WHERE organization.id IS NULL OR plan.id IS NULL
    `),
    audit_event_orphans: await countIntegrityFailures(database, `
      SELECT COUNT(*)::TEXT AS count
      FROM audit_events event
      LEFT JOIN organizations organization ON organization.id = event.organization_id
      LEFT JOIN users actor ON actor.id = event.actor_user_id
      WHERE (event.organization_id IS NOT NULL AND organization.id IS NULL)
         OR (event.actor_user_id IS NOT NULL AND actor.id IS NULL)
    `),
  };

  // Check every restored composite FK, not just a few historical parent links.
  // Identifiers/expressions come only from PostgreSQL's schema catalogue; no row
  // values or caller SQL are returned. MATCH SIMPLE nullable relationships skip
  // rows with any NULL key, matching PostgreSQL semantics.
  const foreignKeys = await database.query<{ name: string; child: string; parent: string;
    children: string[]; parents: string[]; validated: boolean }>(`
    SELECT c.conname AS name, child.relname AS child, parent.relname AS parent,
      c.convalidated AS validated,
      ARRAY(SELECT a.attname::TEXT FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY ord) AS children,
      ARRAY(SELECT a.attname::TEXT FROM unnest(c.confkey) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY ord) AS parents
    FROM pg_constraint c JOIN pg_class child ON child.oid=c.conrelid
      JOIN pg_class parent ON parent.oid=c.confrelid JOIN pg_namespace n ON n.oid=child.relnamespace
    WHERE c.contype='f' AND n.nspname='public' ORDER BY child.relname,c.conname
  `);
  if (!foreignKeys.rows.length || foreignKeys.rows.some(row => !row.validated)) {
    throw new Error('Restored foreign-key validation is incomplete');
  }
  for (const key of foreignKeys.rows) {
    const present = key.children.map(column => `child.${identifier(column)} IS NOT NULL`).join(' AND ');
    const matches = key.children.map((column, index) =>
      `parent.${identifier(key.parents[index]!)}=child.${identifier(column)}`).join(' AND ');
    integrity[`fk:${key.child}:${key.name}`] = await countIntegrityFailures(database,
      `SELECT COUNT(*)::TEXT AS count FROM public.${identifier(key.child)} child
       WHERE ${present} AND NOT EXISTS(SELECT 1 FROM public.${identifier(key.parent)} parent WHERE ${matches})`);
  }
  const checks = await database.query<{ name: string; table: string; expression: string; validated: boolean }>(`
    SELECT c.conname AS name,r.relname AS table,pg_get_expr(c.conbin,c.conrelid) AS expression,c.convalidated AS validated
    FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace
    WHERE c.contype='c' AND n.nspname='public' ORDER BY r.relname,c.conname
  `);
  const contactPhoneCheck = checks.rows.find(check =>
    check.table === 'users' && check.name === 'users_contact_phone_format');
  // pg_get_expr deparses the canonical 022 CHECK with an explicit text cast.
  integrity.invalid_contact_phone_constraint = contactPhoneCheck?.validated &&
    contactPhoneCheck.expression === `(contact_phone ~ '${contactPhonePattern}'::text)` ? '0' : '1';
  if (integrity.missing_nullable_phone_columns === '0') {
    integrity.noncanonical_contact_phones = await countIntegrityFailures(database, `
      SELECT COUNT(*)::text AS count FROM public.users
      WHERE contact_phone IS NOT NULL AND contact_phone !~ $1
    `, [contactPhonePattern]);
  }
  // Accepted 012 deliberately retains NOT VALID checks for legacy audit facts.
  // Re-evaluate ALL actual rows here, including those constraints, without
  // mutating validation state or pretending the catalogue flag was validated.
  if (!checks.rows.length) throw new Error('Restored CHECK catalogue is missing');
  for (const check of checks.rows) {
    integrity[`check:${check.table}:${check.name}`] = await countIntegrityFailures(database,
      `SELECT COUNT(*)::TEXT AS count FROM public.${identifier(check.table)} WHERE NOT (${check.expression})`);
  }
  integrity.invalid_owner_mailbox_links = await countIntegrityFailures(database, `
    SELECT COUNT(*)::text AS count
    FROM public.commercial_owner_mailbox_challenges c
    JOIN public.commercial_onboarding_invitations i ON i.id = c.invitation_id
    JOIN public.commercial_agreements a ON a.id = i.agreement_id
    JOIN public.commercial_access_requests r ON r.id = a.access_request_id
    WHERE c.expires_at > i.expires_at
      OR (c.consumed_at IS NOT NULL AND (
      i.consumed_at IS NULL OR a.status <> 'activated' OR r.status <> 'activated'
      OR i.consumed_organization_id IS DISTINCT FROM a.organization_id
      OR c.normalized_email IS DISTINCT FROM lower(btrim(r.email))
      OR EXISTS (SELECT 1 FROM public.commercial_owner_mailbox_challenges other
        WHERE other.invitation_id = c.invitation_id AND other.id <> c.id AND other.consumed_at IS NOT NULL)
      OR NOT EXISTS (
        SELECT 1 FROM public.user_email_identities e
        WHERE e.user_id = i.consumed_user_id AND e.normalized_email = c.normalized_email
          AND e.verified_at IS NOT NULL
      )
    )) OR (c.consumed_at IS NULL AND c.revoked_at IS NULL
      AND (i.consumed_at IS NOT NULL OR i.revoked_at IS NOT NULL
        OR c.normalized_email IS DISTINCT FROM lower(btrim(r.email))))
  `);
  integrity.missing_owner_mailbox_guards = await countIntegrityFailures(database, `
    WITH relations AS (
      SELECT 'public.commercial_owner_mailbox_challenges'::regclass AS challenge,
        'public.commercial_onboarding_invitations'::regclass AS invitation
    ), columns AS (
      SELECT r.*, id.attnum AS id_key, parent_id.attnum AS parent_key,
        invitation_id.attnum AS invitation_key, secret_hash.attnum AS secret_key
      FROM relations r
      JOIN pg_attribute id ON id.attrelid = r.challenge AND id.attname = 'id' AND id.attnotnull
      JOIN pg_attribute parent_id ON parent_id.attrelid = r.invitation AND parent_id.attname = 'id'
      JOIN pg_attribute invitation_id ON invitation_id.attrelid = r.challenge
        AND invitation_id.attname = 'invitation_id' AND invitation_id.attnotnull
      JOIN pg_attribute secret_hash ON secret_hash.attrelid = r.challenge
        AND secret_hash.attname = 'secret_hash' AND secret_hash.attnotnull
    ), canonical_checks(name, expression) AS (
      VALUES
        ('owner_mailbox_normalized_email',
          $expr$(((normalized_email)::text = lower(btrim((normalized_email)::text))) AND ((normalized_email)::text ~ '^[^[:space:]@]+@[^[:space:]@]+$'::text))$expr$),
        ('owner_mailbox_secret_hash',
          $expr$(secret_hash ~ '^[0-9a-f]{64}$'::text)$expr$),
        ('owner_mailbox_lifecycle',
          $expr$((expires_at > created_at) AND ((consumed_at IS NULL) OR ((consumed_at >= created_at) AND (consumed_at < expires_at))) AND ((revoked_at IS NULL) OR (revoked_at >= created_at)) AND ((consumed_at IS NULL) OR (revoked_at IS NULL)))$expr$)
    ), validated AS (
      SELECT c.* FROM pg_constraint c CROSS JOIN relations r
      WHERE c.conrelid = r.challenge AND c.convalidated
        AND coalesce(to_jsonb(c)->>'conenforced', 'true') = 'true'
    ), unique_indexes AS (
      SELECT i.* FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_am method ON method.oid = idx.relam AND method.amname = 'btree'
      CROSS JOIN relations r
      WHERE i.indrelid = r.challenge AND i.indisunique AND i.indisvalid AND i.indisready
        AND i.indislive AND i.indimmediate AND i.indnkeyatts = 1 AND i.indnatts = 1
    )
    SELECT (
      (SELECT count(*) FROM canonical_checks expected WHERE NOT EXISTS (
        SELECT 1 FROM validated c WHERE c.contype = 'c' AND c.conname = expected.name AND NOT c.connoinherit
          AND pg_get_expr(c.conbin, c.conrelid) = expected.expression
      ))
      + CASE WHEN EXISTS (
        SELECT 1 FROM validated c CROSS JOIN columns k WHERE c.contype = 'f'
          AND c.conname = 'commercial_owner_mailbox_challenges_invitation_id_fkey'
          AND c.confrelid = k.invitation AND c.conkey = ARRAY[k.invitation_key]
          AND c.confkey = ARRAY[k.parent_key] AND c.confdeltype = 'r'
          AND c.confupdtype = 'a' AND c.confmatchtype = 's' AND NOT c.condeferrable
      ) THEN 0 ELSE 1 END
      + CASE WHEN EXISTS (
        SELECT 1 FROM validated c JOIN unique_indexes i ON i.indexrelid = c.conindid
        CROSS JOIN columns k WHERE c.contype = 'p' AND c.conkey = ARRAY[k.id_key]
          AND i.indisprimary AND i.indkey[0] = k.id_key AND i.indpred IS NULL
      ) THEN 0 ELSE 1 END
      + CASE WHEN EXISTS (
        SELECT 1 FROM validated c JOIN unique_indexes i ON i.indexrelid = c.conindid
        CROSS JOIN columns k WHERE c.contype = 'u' AND c.conkey = ARRAY[k.secret_key]
          AND i.indkey[0] = k.secret_key AND i.indpred IS NULL
      ) THEN 0 ELSE 1 END
      + CASE WHEN EXISTS (
        SELECT 1 FROM unique_indexes i JOIN pg_opclass op ON op.oid = i.indclass[0]
        CROSS JOIN columns k
        WHERE op.opcname = 'uuid_ops' AND op.opcnamespace = 'pg_catalog'::regnamespace AND op.opcdefault
          AND i.indoption[0] = 0 AND i.indcollation[0] = 0 AND NOT i.indnullsnotdistinct
          AND i.indexrelid = to_regclass('public.owner_mailbox_one_current')
          AND i.indkey[0] = k.invitation_key AND i.indexprs IS NULL
          AND pg_get_expr(i.indpred, i.indrelid) = '((consumed_at IS NULL) AND (revoked_at IS NULL))'
      ) THEN 0 ELSE 1 END
    )::text AS count
  `);
  integrity.staff_invitation_schema_mismatches = await countIntegrityFailures(database, `
    WITH invitation AS (SELECT 'public.staff_invitations'::regclass AS relation),
    expected_indexes(name, column_name, predicate) AS (VALUES
      ('staff_invitation_active_phone', 'phone', '((revoked_at IS NULL) AND (consumed_at IS NULL))'),
      ('staff_invitation_active_email', 'email', '((email IS NOT NULL) AND (revoked_at IS NULL) AND (consumed_at IS NULL))')
    )
    SELECT (
      CASE WHEN EXISTS (
        SELECT 1 FROM pg_attribute a CROSS JOIN invitation s WHERE a.attrelid=s.relation
          AND a.attname='phone' AND NOT a.attisdropped AND NOT a.attnotnull
          AND format_type(a.atttypid,a.atttypmod)='character varying(32)'
      ) THEN 0 ELSE 1 END
      + CASE WHEN EXISTS (
        SELECT 1 FROM pg_constraint c CROSS JOIN invitation s WHERE c.conrelid=s.relation
          AND c.contype='c' AND c.conname='staff_invitation_open_identity'
          AND c.convalidated AND NOT c.connoinherit AND coalesce(to_jsonb(c)->>'conenforced','true')='true'
          AND pg_get_expr(c.conbin,c.conrelid) = $expr$((consumed_at IS NOT NULL) OR (revoked_at IS NOT NULL) OR (((email IS NOT NULL) OR ((target_user_id IS NOT NULL) AND (phone IS NOT NULL))) AND ((email IS NULL) OR (((email)::text = lower(btrim((email)::text))) AND ((email)::text ~ '^[^[:space:]@]+@[^[:space:]@]+$'::text)))))$expr$
      ) THEN 0 ELSE 1 END
      + (SELECT count(*) FROM expected_indexes expected WHERE NOT EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid=i.indexrelid
        JOIN pg_am am ON am.oid=idx.relam AND am.amname='btree'
        JOIN pg_opclass org_op ON org_op.oid=i.indclass[0] AND org_op.opcname='uuid_ops' AND org_op.opcdefault
        JOIN pg_opclass field_op ON field_op.oid=i.indclass[1] AND field_op.opcname='text_ops' AND field_op.opcdefault
        JOIN pg_attribute org ON org.attrelid=i.indrelid AND org.attnum=i.indkey[0] AND org.attname='organization_id'
        JOIN pg_attribute field ON field.attrelid=i.indrelid AND field.attnum=i.indkey[1] AND field.attname=expected.column_name
        CROSS JOIN invitation s WHERE i.indrelid=s.relation AND idx.relname=expected.name
          AND idx.relnamespace='public'::regnamespace AND i.indexprs IS NULL
          AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive AND i.indimmediate
          AND i.indnkeyatts=2 AND i.indnatts=2 AND NOT i.indnullsnotdistinct
          AND i.indoption[0]=0 AND i.indoption[1]=0 AND i.indcollation[0]=0 AND i.indcollation[1]=field.attcollation
          AND org_op.opcnamespace='pg_catalog'::regnamespace AND field_op.opcnamespace='pg_catalog'::regnamespace
          AND pg_get_expr(i.indpred,i.indrelid)=expected.predicate
      ))
    )::text AS count
  `);
  integrity.invalid_staff_invitation_credentials = await countIntegrityFailures(database, `
    SELECT count(*)::text AS count FROM public.staff_invitations i
    WHERE (i.email IS NOT NULL AND i.email <> lower(btrim(i.email)))
      OR (i.consumed_at IS NULL AND i.revoked_at IS NULL AND (
        (i.email IS NULL AND (i.target_user_id IS NULL OR i.phone IS NULL))
        OR (i.email IS NOT NULL AND i.email !~ '^[^[:space:]@]+@[^[:space:]@]+$')
      ))
      OR (i.consumed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() AND NOT EXISTS (
        SELECT 1 FROM public.identity_challenges c WHERE c.invitation_id=i.id AND c.purpose='staff_invitation'
          AND c.consumed_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now()
      ))
      OR EXISTS (SELECT 1 FROM public.identity_challenges c WHERE c.invitation_id=i.id AND (
        (c.consumed_at IS NOT NULL AND i.consumed_at IS NULL)
        OR (c.consumed_at IS NULL AND c.revoked_at IS NULL AND (i.consumed_at IS NOT NULL OR i.revoked_at IS NOT NULL))
      ))
  `);
  integrity.disabled_triggers = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='public' AND t.tgenabled='D'
  `);
  integrity.missing_history_guards = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM (VALUES
      ('customer_due_entries','customer_due_entries_append_only'),
      ('stock_movements','stock_movements_append_only'),
      ('stock_movements','stock_purchasing_reversal_guard'),
      ('purchase_receipts','purchase_receipts_immutable'),
      ('purchase_receipt_lines','purchase_receipt_lines_immutable'),
      ('hr_events','hr_events_immutable'),('hr_leave_decisions','hr_decisions_immutable'),
      ('hr_commands','hr_commands_immutable'),('hr_leave_requests','hr_guard'),
      ('hr_shift_assignments','hr_guard'),('work_tasks','work_tasks_guard'),
      ('work_tasks','work_tasks_history'),('work_tasks','work_tasks_complete'),
      ('work_task_events','work_task_events_immutable'),
      ('work_task_commands','work_task_commands_immutable')) required(relation,name)
    WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='public'
      AND r.relname=required.relation AND t.tgname=required.name AND t.tgenabled='O')
  `);
  integrity.missing_hr_exclusions = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM (VALUES ('hr_leave_requests'),('hr_shift_assignments')) required(relation)
    WHERE NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='public'
      AND r.relname=required.relation AND c.contype='x' AND c.convalidated)
  `);
  integrity.stock_projection_mismatches = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM stock_balances b FULL JOIN
      (SELECT item_id,location_id,SUM(quantity_delta) quantity FROM stock_movements GROUP BY item_id,location_id) m
      USING(item_id,location_id) WHERE b.item_id IS NULL OR b.quantity IS DISTINCT FROM COALESCE(m.quantity,0)
  `);
  integrity.dues_reversal_mismatches = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM customer_due_entries r JOIN customer_due_entries e ON e.id=r.reverses_entry_id
      WHERE r.entry_type='reversal' AND (e.entry_type='reversal' OR e.amount_minor<>r.amount_minor)
  `);
  integrity.stock_reversal_mismatches = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM stock_movements r JOIN stock_movements m ON m.id=r.reverses_movement_id
      WHERE r.movement_type='reversal' AND (m.movement_type='reversal'
        OR r.quantity_delta+m.quantity_delta<>0 OR m.purchase_receipt_line_id IS NOT NULL)
  `);
  integrity.crm_conversion_mismatches = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM crm_leads
      WHERE (status='converted') IS DISTINCT FROM (converted_customer_id IS NOT NULL)
  `);
  integrity.receipt_movement_mismatches = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM purchase_receipt_lines r JOIN stock_movements m ON m.id=r.movement_id
      WHERE m.purchase_receipt_line_id IS DISTINCT FROM r.id OR m.movement_type<>'receive' OR m.quantity_delta<>r.quantity
  `);
  integrity.over_received_lines = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM purchase_order_lines l JOIN
      (SELECT purchase_order_line_id,SUM(quantity) quantity FROM purchase_receipt_lines GROUP BY purchase_order_line_id) r
      ON r.purchase_order_line_id=l.id WHERE r.quantity>l.ordered_quantity
  `);
  integrity.hr_leave_publication_conflicts = await countIntegrityFailures(database, `
    SELECT COUNT(*)::TEXT AS count FROM hr_leave_requests l JOIN hr_shift_assignments s
      ON s.organization_id=l.organization_id AND s.membership_id=l.membership_id
      WHERE l.status='approved' AND s.status='published' AND daterange(l.start_date,l.end_date,'[]') &&
        daterange((s.starts_at AT TIME ZONE s.timezone_snapshot)::date,
        ((s.ends_at-interval '1 microsecond') AT TIME ZONE s.timezone_snapshot)::date,'[]')
  `);
  integrity.task_projection_mismatches = await countIntegrityFailures(database, `
    SELECT count(*)::text AS count FROM work_tasks t
    LEFT JOIN work_task_events e ON e.task_id=t.id AND e.organization_id=t.organization_id
      AND e.branch_id=t.branch_id AND e.resulting_version=t.version
    WHERE e.id IS NULL OR (SELECT count(*) FROM work_task_events all_events WHERE all_events.task_id=t.id)<>t.version
      OR (e.new_status,e.new_assignee,e.new_due_at,e.new_priority,e.new_due_timezone,e.action,e.actor_user_id,e.actor_membership_id,e.reason,e.occurred_at)
      IS DISTINCT FROM (t.status,t.assigned_membership_id,t.due_at,t.priority,t.due_timezone,t.last_action,t.updated_by,t.actor_membership_id,t.last_reason,t.updated_at)
  `);
  integrity.task_history_chain_mismatches = await countIntegrityFailures(database, `
    WITH chain AS (SELECT e.*,lag(new_status) OVER w AS previous_status,lag(new_assignee) OVER w AS previous_assignee,
      lag(new_due_at) OVER w AS previous_due,lag(new_priority) OVER w AS previous_priority,
      lag(new_due_timezone) OVER w AS previous_zone,lag(resulting_version) OVER w AS previous_version
      FROM work_task_events e WINDOW w AS (PARTITION BY task_id ORDER BY resulting_version))
    SELECT count(*)::text AS count FROM chain e WHERE
      (resulting_version=1 AND (action<>'task.created' OR old_status IS NOT NULL OR new_status<>'todo')) OR
      (resulting_version>1 AND (previous_version IS DISTINCT FROM resulting_version-1 OR
       (old_status,old_assignee,old_due_at,old_priority,old_due_timezone) IS DISTINCT FROM
       (previous_status,previous_assignee,previous_due,previous_priority,previous_zone))) OR
      new_status NOT IN ('todo','in_progress','completed','cancelled') OR
      (action='task.started' AND (old_status,new_status) IS DISTINCT FROM ('todo','in_progress')) OR
      (action='task.reset' AND (old_status,new_status) IS DISTINCT FROM ('in_progress','todo')) OR
      (action='task.completed' AND (old_status NOT IN ('todo','in_progress') OR new_status<>'completed')) OR
      (action='task.cancelled' AND (old_status NOT IN ('todo','in_progress') OR new_status<>'cancelled')) OR
      (action='task.reopened' AND (old_status,new_status) IS DISTINCT FROM ('completed','todo')) OR
      (action IN ('task.cancelled','task.reopened') AND (reason IS NULL OR length(btrim(reason))=0)) OR
      (action IN ('task.updated','task.assigned') AND (old_status NOT IN ('todo','in_progress') OR new_status IS DISTINCT FROM old_status))
  `);
  integrity.task_command_mismatches = await countIntegrityFailures(database, `
    SELECT count(*)::text AS count FROM work_task_events e
    LEFT JOIN work_task_commands c ON c.event_id=e.id
    JOIN memberships m ON m.id=e.actor_membership_id AND m.organization_id=e.organization_id
    WHERE c.event_id IS NULL OR c.actor_membership_id<>e.actor_membership_id OR m.user_id<>e.actor_user_id
      OR c.command<>CASE e.action WHEN 'task.created' THEN 'create' WHEN 'task.updated' THEN 'update'
        WHEN 'task.assigned' THEN 'update' WHEN 'task.cancelled' THEN 'cancel' WHEN 'task.reopened' THEN 'reopen' ELSE 'status' END
  `);
  if (Object.values(integrity).some((count) => count !== '0')) {
    throw new Error('Restored database contains referential or domain-integrity failures');
  }

  return {
    status: 'verified',
    coverage: {
      contractVersion: 'id-01c-recovery-integrity-v1',
      reviewedThrough: '024_staff_mailbox_enrollment.sql',
      // Later migrations are checksum/catalogue checked, not automatically
      // certified for their new domain-specific business invariants.
      additionalMigrations: names.slice(expectedMigrations.length),
    },
    migrations: {
      applied: migrations.length,
      expected: migrations.length,
      names,
    },
    counts,
    integrity,
  };
};

/** Only schema names/counts leave this bounded consistent read-only snapshot.
 * Empty domains prove structure, never populated recovery or application behavior. */
export const verifyRestoredDatabase = (database: PostgresDatabase, migrationsDirectory?: string): Promise<RestoreIntegrityReport> =>
  database.atomic(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='15s'");
    return verifySnapshot(database, migrationsDirectory);
  });
