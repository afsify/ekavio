-- Applied atomically with the migration ledger entry.
CREATE TABLE commercial_owner_mailbox_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID NOT NULL REFERENCES commercial_onboarding_invitations(id) ON DELETE RESTRICT,
  normalized_email VARCHAR(254) NOT NULL,
  secret_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT owner_mailbox_normalized_email CHECK (
    normalized_email = lower(btrim(normalized_email))
    AND normalized_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
  ),
  CONSTRAINT owner_mailbox_secret_hash CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT owner_mailbox_lifecycle CHECK (
    expires_at > created_at
    AND (consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at < expires_at))
    AND (revoked_at IS NULL OR revoked_at >= created_at)
    AND (consumed_at IS NULL OR revoked_at IS NULL)
  )
);
CREATE UNIQUE INDEX owner_mailbox_one_current
  ON commercial_owner_mailbox_challenges (invitation_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX owner_mailbox_invitation_history
  ON commercial_owner_mailbox_challenges (invitation_id, created_at DESC);
CREATE INDEX owner_mailbox_email_history
  ON commercial_owner_mailbox_challenges (normalized_email, created_at DESC);
