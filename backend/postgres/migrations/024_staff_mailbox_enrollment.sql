-- Close unsafe outstanding credentials before enforcing the new identity shape.
WITH cutoff AS (SELECT clock_timestamp() AS at),
duplicates AS (
  SELECT organization_id, email
  FROM staff_invitations, cutoff
  WHERE revoked_at IS NULL AND consumed_at IS NULL AND expires_at > cutoff.at AND email IS NOT NULL
  GROUP BY organization_id, email HAVING count(*) > 1
), revoked AS (
  UPDATE staff_invitations i SET revoked_at = cutoff.at
  FROM cutoff
  WHERE i.revoked_at IS NULL AND i.consumed_at IS NULL AND (
    i.expires_at <= cutoff.at
    OR (i.target_user_id IS NULL AND i.email IS NULL)
    OR (i.email IS NOT NULL AND (i.email <> lower(btrim(i.email)) OR i.email !~ '^[^[:space:]@]+@[^[:space:]@]+$'))
    OR NOT EXISTS (
      SELECT 1 FROM identity_challenges c WHERE c.invitation_id=i.id AND c.purpose='staff_invitation'
        AND c.consumed_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > cutoff.at
    )
    OR EXISTS (SELECT 1 FROM duplicates d WHERE d.organization_id=i.organization_id AND d.email=i.email)
  )
  RETURNING i.id, i.revoked_at
), challenges AS (
  UPDATE identity_challenges c SET revoked_at=r.revoked_at
  FROM revoked r WHERE c.invitation_id=r.id AND c.consumed_at IS NULL AND c.revoked_at IS NULL
)
INSERT INTO account_security_events (action, invitation_id, occurred_at)
SELECT 'invitation.revoked', id, revoked_at FROM revoked;

ALTER TABLE staff_invitations ALTER COLUMN phone DROP NOT NULL,
  ADD CONSTRAINT staff_invitation_open_identity CHECK (
    consumed_at IS NOT NULL OR revoked_at IS NOT NULL OR (
      (email IS NOT NULL OR (target_user_id IS NOT NULL AND phone IS NOT NULL))
      AND (email IS NULL OR (email = lower(btrim(email)) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'))
    )
  );
CREATE UNIQUE INDEX staff_invitation_active_email ON staff_invitations (organization_id, email)
  WHERE email IS NOT NULL AND revoked_at IS NULL AND consumed_at IS NULL;
