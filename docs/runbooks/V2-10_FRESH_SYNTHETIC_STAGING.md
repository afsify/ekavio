# V2-10 fresh synthetic staging release

**NO-GO FOR HOSTED DEPLOYMENT until the gates below pass.**
**NO-GO FOR REAL CUSTOMER DATA.** This procedure covers a new synthetic-only
environment. Each approval below is separate. Approval of this runbook does
not authorize any hosted action.

## Accepted release and protected resources

- Repository `afsify/ekavio` at `ba5a7cce576905c8f8741283f2cccb64e2a6f94c`.
- Tree `63418a6286aaa4aff6f78b29ca396c0ddd7d943a`.
- [Exact-main foundation CI](https://github.com/afsify/ekavio/actions/runs/48774284746/job/149946019422)
  passed 91/91, including MG-01 and MG-03. Use that evidence.
- Canonical migrations 001–024. Inventory SHA-256
  `24f70e0fb0514e58774ec33a5161d60ac2f834435678d648d21a030d039ebbb8`.

Preserve the historical Neon project `rapid-morning-18513586`, branch
`br-empty-mountain-b3pj12jl`, compute `ep-round-wildflower-b31ix6w2` and
`neondb`. Preserve the existing [frontend](https://dashboard.render.com/static/srv-dapqp70473hc73buqmtg)
deployment `dep-dbksgnijnfac739rg8ng`, [backend](https://dashboard.render.com/web/srv-dappsjrtqb8s73dcg2s0)
deployment `dep-dbm78i61egvs73bid310`, their credentials, archives and backup
workflows. Keep Auto-Deploy, automatic triggers and previews off. Production
credentials never cross between environments. The frozen source-bound 021
recovery and old-revision drain requirements for the historical environment
remain in the [controlled-outage runbook](V2-10_MAINTENANCE_GATE.md).
[ADR 0034](../adr/0034-fail-closed-maintenance-startup.md) continues to govern
startup and release approval.

## Ordered release gates

### 1. Review and verify the ₹0 budget

The owner approves the runbook after independent review. Before requesting
resources, obtain a dated, sanitized receipt from the intended Render
workspace’s [Billing dashboard](https://dashboard.render.com/billing#included-usage).
Record the workspace and plan, billing-period reset, shared Free instance hours
used and remaining out of 750, included Starter build-pipeline minutes used
and remaining, outbound bandwidth used and remaining, and custom-domain slots
used and included. Record the projected incremental use for the backend,
frontend, and at least one recovery or corrective build. Confirm how charges
are prevented for both build minutes and bandwidth. A build spend limit only
covers the build pipeline. Require ₹0 incremental setup and recurring cost.
Stop when headroom or protection from overages is unverified. No paid compute,
add-ons, quota upgrades or keep-awake traffic. Confirm spare capacity in the
Neon Free organization and in any approved validation, recovery or email
service used by the release. [Render Free limits](https://render.com/docs/free) ·
[Neon plans](https://neon.com/docs/introduction/plans)

### 2. Create and identify one empty Neon target

Require an explicit provisioning approval limited to the proposed Free project
and its default resources. Create a new PostgreSQL 18 root database from
scratch. Verify provider project, branch, compute, database, region and plan,
then obtain a separately authorized read-only target-identity and emptiness
receipt. Require no EkaVio objects, migration ledger, imported rows or legacy
source. Record provenance from creation and use only synthetic fixtures.
The owner's historical synthetic-data attestation is separate from this
receipt and from any archive-specific evidence.

### 3. Initialize and bootstrap the new target

Require separate approval to initialize the identified database. Use a direct,
certificate-verified TLS session for the accepted migration runner and confirm
`btree_gist` support. Apply canonical 001–024 with `npm run db:migrate`
from the accepted build. Require exactly 24 canonical checksums, the approved
inventory digest and no pending, unexpected or mismatched migrations. Stop
on partial failure, record the ledger, and obtain approval before resuming.

With separately approved synthetic bootstrap, use the existing
`npm run staging:bootstrap` on the new target only, in a one-off staging
operator process outside the production runtime. Before running it, verify
the exact hosted target and keep application writers and migration jobs
stopped. The command checks the canonical 001–024 ledger, the four
migration-seeded modules and add-ons with their exact links, and that the
remaining application tables are empty. This check does not replace the
operator-side target verification or writer freeze. Review the operator,
branch, Pilot Core and catalogue effects. The bootstrap establishes the Pilot Core
trial before admitting the first licensed membership. It uses the reviewed
synthetic phone and password through the existing phone sign-in path. Email
identity requires the normal mailbox-proof flow. A populated target or
partial installation stops bootstrap. After an error or uncertain result,
inspect the target with separate approval before any further action. The
command does not reconcile an existing installation.

Use canonical entitlements and explicit seat capacity for further fixtures.
The PostgreSQL operational-authority row records the fresh staging runtime
direction. Preserve the separate commercial and historical recovery gates.
Use dedicated credentials, keep migration and runtime access separate, and
keep bootstrap inputs out of hosted application configuration and shared logs.

### 4. Qualify the release privately

Approve any disposable fixture creation or hosted connection separately.
Run the production backend target and matching frontend build from the
accepted SHA on an operator-controlled isolated runner within existing
resource safeguards. Bind ingress to loopback. Use trusted HTTPS and a
same-site origin pair for browser checks. Use a separate disposable
synthetic PostgreSQL 18 target with TLS and all 24 migrations. Inspect deployed configuration values only in sanitized
form. Require the exact image revision and packaged digest, successful
maintenance and approved normal-mode startup, and failure with missing or
stale approval or an invalid ledger.

Require successful synthetic login, refresh rotation, revocation and S1-R
recovery, Socket.IO reconnect and scope checks, RBAC and tenant/branch
denials, catalogue, entitlement and seat controls. Test explicit
existing-account invitation acceptance and mailbox-proven owner and staff
enrollment with isolated injected mail capture. Verify private frontend API
and socket origin wiring, secure cookies and PWA cache boundaries. Verify the
separate hosted frontend build settings without exposing a normal listener. Record
which domains and flows were exercised. Render Free does not provide
protected normal-mode validation on the exact live instance. This private
rehearsal covers the release artifact and configuration contract. Hosted
routing and provider delivery require their own evidence.

### 5. Qualify a fresh encrypted recovery point through 024

Approve source-bound capture only after the new source is identified and
its synthetic writers are frozen. Bind its project, branch, compute,
database, capture time, 24 checksums, count-only baseline, archive digest
and approved public-key fingerprint in the evidence. Use approved encrypted
storage outside Git and the [backup and restore runbook](V2-07A_BACKUP_RESTORE.md).
Use new source binding for this environment without repointing the historical
backup workflow.

Approve retrieval, offline decryption, restore into a newly isolated
compatible PostgreSQL 18 target, and exact plaintext and test-target cleanup
as distinct actions. On the untouched restore require 24 matching checksums,
zero pending or unexpected migrations, equal counts for recorded tables
and zero integrity failures using `recovery:verify` and
`id-01c-recovery-integrity-v1`. Record populated and empty domains separately.
Require populated evidence for any recovery behavior claimed. Confirm
cleanup of the exact disposable resources and preservation of the encrypted
original. This qualifies the new source only. Free history and a successful
manual capture do not satisfy historical archive or scheduled retention
requirements.

### 6. Deploy new Render resources in maintenance

Approve the exact new Free Docker backend and static frontend separately
from provisioning Neon. Keep the existing services untouched and retain
the ₹0 controls. Turn off Auto-Deploy, automatic triggers and previews
before initial deploy. Pin the accepted SHA and verify the actual deployment
and branch. The backend starts with `EKAVIO_OPERATING_MODE=maintenance`
and no `EKAVIO_NORMAL_RELEASE`. Use the reviewed liveness probe for the
held deploy. Require HTTP 200 from `/health/live` with the exact revision and
HTTP 503 from `/health/ready`. Check application requests, invitation routes, polling and
WebSocket upgrades on every reachable hostname. Require rejection and no
upgrade. Verify the service has never run a previous normal revision and
points only to the new target before any normal start. Missing identity,
unexpected traffic or an unexpected deploy blocks progression.

### 7. Approve domain reuse and the first public normal startup

Require separate domain-transfer approval. Record existing Render bindings,
Vercel DNS targets and TTLs, certificates, default URLs, service IDs and a
reversible mapping for `ekavio.afsify.com` and `api.ekavio.afsify.com`.
Verify workspace domain allowance, HTTPS, same-site browser behavior and
the frontend build-time `VITE_API_URL` and `VITE_SOCKET_URL`. Keep the
new backend in maintenance during reassignment. A binding transfer can interrupt the old URLs even
though the old deployments remain intact. Verify DNS/TLS and the held
backend on custom and default origins before activation.

The owner then separately approves the first **public** normal-mode start,
naming the backend deployment, exact SHA, target database, inventory digest,
frontend deployment, origins, staffed validation window and fail-closed
action. This is the first exposure of the new normal instance. Set
`EKAVIO_OPERATING_MODE=normal` and `EKAVIO_NORMAL_RELEASE=<revision>:<digest>`
only for that approval. Use exact backend CORS and Socket.IO origins and
`APP_PUBLIC_URL`, private runtime secrets and a TLS connection bound to
the new project. Independently verify HTTP 200 from `/health/ready` and the
actual live revision. Never infer public release approval from liveness, fresh schema
or accepted CI.

### 8. Validate live synthetic flows and email

Within the approved window, validate both exact revisions, browser login,
reload/refresh, logout/revocation, Socket.IO authorization and reconnect,
tenant and branch boundaries, entitlements, licensed seats and PWA cache
behavior. Use only approved synthetic accounts and fixtures. Default hosted
mail to disabled. Render Free blocks standard SMTP delivery ports.
Separately approve HTTPS Resend configuration and a
delivery smoke test using a verified sender, reviewed Free quota, scoped
sending credentials and allowlisted synthetic recipients. Verify mailbox
proof, enrollment and recovery without exposing tokens or addresses.
Injected capture proves application behavior. Treat real delivery and
mail-dependent journeys as pending until hosted delivery passes.
[Identity email operations](IDENTITY_EMAIL_RECOVERY.md)

## Stop and rollback

On an unexpected target, quota charge risk, exposure, data anomaly or
failed check, stop progression. Under the release's preapproved emergency
authority suspend the new backend if ingress is uncertain. Return to the
pinned maintenance configuration with normal-release approval removed.
Restore DNS and Render bindings only under the separately approved rollback
map, with each frontend paired to its own backend and database. Do not use
Free resume to select a revision. Never roll a database backward, restore
over either live source or reopen an unverified pairing.

## First resource-provisioning approval to request

> I authorize creating exactly one Neon **Free** PostgreSQL 18 project named
> **ekavio-staging-v2** in organization **org-wispy-morning-87685993**, with
> region **aws-ap-southeast-1** if available at ₹0. Creation may provision only
> the provider-default root branch, primary compute, empty database and
> default role. Stop on any plan, region, cost or name mismatch. Return the
> generated resource IDs privately and keep credentials out of the receipt.
> This approval ends after project creation and read-only provider metadata
> verification. Database inspection, migrations, bootstrap, backups, restore,
> Render resources, DNS and activation each require separate approval.
