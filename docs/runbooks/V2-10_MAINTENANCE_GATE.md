# V2-10 controlled outage and maintenance gate

## Local evidence and provider prerequisites

The maintenance binary is designed to start without PostgreSQL, mail or application runtime configuration. Verify its behavior against disposable schema 021 and 024 before accepting a candidate. Local tests do not certify Render routing, old-revision drain, recovery of a hosted archive, or release readiness.

An independent ingress restriction covering the live Render Free backend has not been demonstrated. The gate only closes ingress on the revision running in maintenance. Starting normal mode can expose that revision as soon as the provider routes traffic to it. Provider health checks and the gate alone cannot establish protected hosted validation. Keep hosted normal activation blocked until a separately approved control covers custom domains, the direct origin, Socket.IO and any other writer paths. Qualify the control and operator-only validation access before scheduling the outage. Implementing or purchasing a provider or edge control requires separate approval.

Keep Render Auto-Deploy and PR previews off. Before a separately approved guarded deploy, verify the pinned SHA, source endpoint, deployment metadata and a way to keep the direct origin and every other origin closed while changing revisions. A Free service resume does not select a new deploy. The Docker probe uses /health/live in maintenance and /health/ready otherwise. Render's external probe is configured separately: qualify and approve /health/live for the held deploy before relying on it. Once normal mode is active, verify /health/ready independently and separately approve restoring the external readiness probe. A successful liveness probe means only that the closed listener started.

For first activation of a separate, fresh synthetic environment, see the
[Fresh Synthetic Staging runbook](V2-10_FRESH_SYNTHETIC_STAGING.md). The outage,
ingress and recovery requirements below still apply to the historical source.

## Synthetic acceptance

From the backend directory, the usual npm test command includes the process-level gate tests. Build the backend before running the named rehearsal. Set POSTGRES_MAINTENANCE_TLS_URL privately to the postgres maintenance database on the exact owned disposable loopback instance, with sslmode=verify-full and its synthetic sslrootcert. Run:

    npm run build
    npm run test:maintenance-gate

The foundation workflow runs this rehearsal in a mandatory step against a separate disposable TLS PostgreSQL 17.11 container. The ordinary foundation database remains unchanged. A missing build or TLS fixture fails the gate. The rehearsal executes the compiled backend. Production Docker runtime and packaged-file checks remain a distinct acceptance item.

The suite creates and removes a uniquely named synthetic database. It requires a verified loopback target. It does not use hosted credentials or external delivery.

## Sequence

1. Name the owner as cutover operator and rollback decision owner. Approve a rehearsed outage window, exact immutable guarded build, external probe change, and fail-closed recovery option. Set EKAVIO_OPERATING_MODE=maintenance and remove EKAVIO_NORMAL_RELEASE from the effective service configuration before the held deployment. With the source still at 021, deploy only that approved build in maintenance. Check the SHA and 503s on each public origin for API traffic, polling and WebSocket upgrades. Prove the pre-gate instance, in-flight work, sockets and its database connections are gone. Stop other writer paths and verify the database freeze independently. Require provider evidence that the old deployment and instances are stopped, no rollback or restart is queued, and suspension or resume cannot reintroduce the old configuration in this sequence. A new environment setting does not invalidate an older instance’s configuration. Stop if the platform can route to or restart an unguarded revision.
2. While writers remain stopped, separately approve and capture an encrypted source-bound 001–021 recovery point. Bind source identity, capture time, migration checksums, count-only parity receipt, archive digest and approved key fingerprint to that frozen state. Separately approve retrieval, decryption, restore to an isolated compatible PostgreSQL target and exact cleanup. The 021 verifier is v2-10-recovery-integrity-v1 from 27faab9e9db1eeced356173df8713a9e19ef8160. Require canonical checksums, count parity and no integrity failures. Stop if a writer resumes or the recovery evidence fails.
3. Separately approve applying only forward migrations 022–024 through the accepted migration runner on the pinned direct session-capable connection. Never reapply 021. Verify the exact 24 checksums and count-only integrity with id-01c-recovery-integrity-v1. Diff and classify invitation revocation and reservation counts without emitting rows. Keep public ingress closed.
4. Verify the exact candidate, schema and isolated synthetic flows. Stop at maintenance unless the independently enforced hosted closure has already been demonstrated and a named operator can reach a restricted synthetic validation path. Under separate authorization, pin the exact backend deploy SHA, set EKAVIO_OPERATING_MODE=normal and EKAVIO_NORMAL_RELEASE=<revision>:<digest> together, and manually activate it behind that closure. Verify the live deployment SHA, readiness, legacy login and sessions, mailbox enrollment, existing-account acceptance, and tenant and seat boundaries before separately approving the matching frontend and public reopening. On any unexpected revision, probe, or security result, keep the restriction in place and remove normal-release approval. If public exposure or an incompatible revision cannot be contained, the owner may separately authorize emergency service suspension. Verify closure and never use Free resume to select a revision.
5. Qualify a separately approved source-bound post-change backup and isolated recovery through 024. Preserve the encrypted recovery evidence and release record.

## Approval digest

From the compiled, reviewed backend artifact's working directory, compute the digest offline:

    node --input-type=module -e "import { readReleaseManifest } from './dist/postgres/releaseLedger.js'; console.log((await readReleaseManifest()).digest)"

Compute this value using the packaged, canonical migration bytes. Windows checkout newline conversion can change the digest, so use exact committed migration bytes for acceptance evidence. The value approves only that specific revision and canonical migration inventory. Do not infer approval from Render health, a successful build, or a matching Git branch. Keep credentials out of diagnostics. Restarting the same approved revision with the same packaged inventory and a matching ledger can resume normal operation. Changed revision or inventory, missing authorization, or a changed or unavailable ledger prevents startup. This is a startup check, not a live database lock. A controlled outage requires explicit removal of the normal-release approval and independent verification that previously authorized instances cannot return.

## Failure and rollback

Before any migration commits, an explicitly approved return to the verified 021 application is possible under controlled traffic. If a migration fails, prior per-file commits remain. Keep ingress shut, capture the ledger, and have the owner approve the next step. After any migration commits, never reopen an unguarded revision or down-migrate. Restore only under a separate data-loss decision and to a new isolated target first. If an exact compatible revision or a retained maintenance artifact cannot be verified, extend the outage. Do not open traffic to compensate for a failed deploy.
