# ADR 0033: Mailbox-proven staff enrollment

## Decision

New staff enroll with a normalized email through the existing hash-only
48-hour staff invitation challenge. Only the email transport receives the
new-account link. Redeeming its fragment sets the initial password, creates a
phone-less user and verified mailbox, and creates the authorized membership
and branch assignments in the same transaction. The transaction consumes
both credentials and appends security and administration events. The
recipient explicitly signs in afterward.

Existing users receive an invitation bound to their PostgreSQL user ID.
Verified email or an unambiguous legacy sign-in phone can identify that
account. If both are provided, any existing match must be the same account.
Pending and replaced-only email identities do not authorize matching.
Contact phone never participates. Authenticated acceptance requires the exact
bound user and changes no identity or credential. A private handoff is
available only for an existing account identified by its legacy sign-in phone.

Catalogue and organization locks serialize seat changes. Invitation locks
precede challenge locks. Creation checks the issuer, grant, branches and
available seats. Redemption rechecks issuer authority, the grant, active
in-tenant branches and current capacity. PostgreSQL email uniqueness protects
concurrent claims, including other account flows. Losing a claim rolls back
provisioning and requires explicit reissue for the existing account.

## Cutover and rollback

Block POST staff invitation creation and both POST staff acceptance routes at
every ingress before migration. Drain in-flight requests and old revisions,
including direct service access. Keep identity inspection read-only. Apply
001–024, verify checksums and count-only integrity, then install the matching
backend and frontend. Verify that old revisions stay unreachable and exercise
new email enrollment plus authenticated existing-account acceptance with
synthetic fixtures before separately approving route reopening.

Migration 024 preserves existing users, consumed and revoked history, valid
bound manual invitations and unique eligible historical email invitations
with a live challenge. Historical code sent email-bearing links only through
email. The migration makes no claim that delivery actually occurred. It
revokes expired, invalid and unbound manual invitations and every member of
an outstanding duplicate email group rather than selecting a winner. It also
revokes their unused challenges so the reservations are released. An
authorized administrator can reissue to a normalized mailbox. Verification
of historical deployment provenance and inventory is required before hosted
rollout.

A pre-024 backend must never serve invitation writes or redemption after this
migration. The new database check rejects unbound manual inserts, but cannot
prevent an old handler from creating a phone-first identity using a previously
emailed invitation. Block `POST /api/staff/invitations`,
`POST /api/auth/accept-invitation` and
`POST /api/auth/accept-existing-invitation` and drain requests before rolling
back. Keep them blocked until a compatible backend passes synthetic
validation. Keep the forward-only migration, history and created identities.
