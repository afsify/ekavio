# ADR 0031: Email-first identity and optional contact phone

Status: Proposed for independent review. Extends ADRs 0003, 0008, 0015, 0021 and 0022.

## Decision

New email-first accounts authenticate with a verified normalized email and password. PostgreSQL user IDs remain the identity referenced by sessions, memberships and history. Migration 022 permits NULL in users.phone, the legacy login column. Existing values, including ambiguous legacy formats, retain their current lookup and conflict behavior. The optional users.contact_phone is normalized contact information. It may be shared, changed or cleared. Only the signed-in user can update their own contact through the account route. Neither login, recovery, invitation matching nor authorization consults that column.

Keep the migration 013 normalized-email and per-user pending/verified uniqueness indexes. Lock and transact claims and verification, map uniqueness conflicts to a safe failure, and preserve the current verified mailbox during replacement. Pending and replaced addresses grant no email login or recovery. The recovery verifier flags a durable phone-less account without a verified mailbox. A contact phone cannot satisfy this invariant.

## Provisioning decision for later batches

Bind a single-use, expiring, hash-only mailbox challenge to the intended email and onboarding operation. Prove control before accepting an initial password or issuing a session. Atomically create the email-only identity, verified mailbox and authorized membership after proof. Keep incomplete enrollment separate from a usable user account. Supersede or expire stale claims without allowing a claimant to choose another person's password. Use generic public responses, rate limits and delivery cooldowns. Preserve reset expiry, revocation, refresh rotation and explicit sign-in after reset.

Authenticated existing users must match the invited server identity and explicitly accept. A manually handed-off token or commercial contact address alone cannot verify a mailbox. Keep role, branch, tenant and licensed-seat checks on redemption. Platform operator status needs separate, private authorization and can never derive from a mailbox domain, tenant role or public signup.

## Compatibility and rollout

Apply the forward migration before the compatible backend. Keep production public registration closed. Legacy account creation, commercial and staff workflows retain their existing phone requirements in this batch. Later migrations must adapt their contact constraints and phone-based conflict handling before enabling phone-less onboarding. Existing identities can add and verify email through Settings. Retire legacy phone login only after a separately reviewed adoption, recovery and rollback plan. Preserve legacy identifiers and relationships throughout. A synthetic migration run does not certify an archive restore.
