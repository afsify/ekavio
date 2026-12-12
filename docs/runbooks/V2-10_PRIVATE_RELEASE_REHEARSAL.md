# V2-10 private production rehearsal on GitHub Actions

This procedure uses synthetic data on one disposable standard GitHub-hosted
Ubuntu runner. It does not authorize a hosted bootstrap, deployment, customer
data, changes to provider settings, backup operations, or a dispatch.

## Review and approval

1. Independently review the workflow and harness patch. Publish and integrate
   it only under separate approval. GitHub requires the dispatch workflow on
   the default branch. Its checkout is the reviewed workflow revision. The
   application checkout always uses
   `2b1b99b75973bd0a060cf2f1a70d9e2352187e10`, tree
   `498ad2e2562a523445814d9348eba85c1337e66d`.
2. Confirm the repository remains public and the job uses the standard
   `ubuntu-24.04` x64 label. Standard public-repository runner compute is free.
   The workflow uploads no artifacts and writes no caches. If the repository
   or runner no longer meets those conditions, stop for a cost review.
3. Obtain approval for one dispatch from the exact independently reviewed
   default-branch workflow revision. Supply that SHA as `reviewed_harness_sha`.
   The job requires it to match the dispatch and tooling checkout. Verify the run's workflow commit and
   application pin. Allow at most 35 minutes and one Chromium worker.
   After failure, inspect the stage receipt before requesting another run.

[GitHub runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) ·
[Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage) ·
[Manual dispatch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

## What to inspect

- The harness checks free memory and disk, stages digest-pinned images and
  locked dependencies, and builds from archived application Git bytes. It
  reports the backend image ID, OCI revision, frontend file digest, and all
  24 packaged migration checksums. The inventory digest is
  `24f70e0fb0514e58774ec33a5161d60ac2f834435678d648d21a030d039ebbb8`.
- Both owned bridges must use isolated gateway mode, disable IPv6 and publish
  no ports. The runner inspects every service namespace for routes, IPv6
  addresses and its effective DNS stub, with upstream DNS confined to container
  loopback. App, browser and probe must resolve their owned PostgreSQL alias
  while rejecting external DNS and TCP/UDP access to an owned canary on the
  second bridge. A separate witness proves the canary responds before and
  after the browser run. These probes transmit only fixed test markers.
  Chromium and its gateway share a container, and the gateway
  binds only to its loopback. The browser origins are
  `https://app.ekavio.test:8443` and `https://api.ekavio.test:8443`. The
  short-lived CA is trusted by Chromium, Node, and PostgreSQL clients.
- The production SMTP transport uses authenticated STARTTLS to an isolated
  Mailpit sink. Only synthetic `example.invalid` mailboxes are used. The
  harness retrieves challenge links in memory and uses the real production
  browser and API routes. No production fixture routes, external sender,
  delivery relay, repository secrets, or provider credentials are used.
- Review the phase results for PostgreSQL 18.7 TLS, maintenance holds,
  rejected release approval and ledgers, canonical migration and bootstrap,
  and the normal production browser checks. The accepted foundation proof
  remains separate. This run must exercise session rotation, logout,
  revocation, S1-R response loss, authority, Socket.IO reconnect, both mailbox
  enrollments and existing-account invitations, secure cookies, and offline
  shell behavior with no API or socket cache entries. The browser gateway uses
  one real loopback client address and counts aggregate API, sensitive auth,
  intake and onboarding requests. The aggregate includes preflights. The
  narrower counters exclude preflights because production CORS handles them
  before the route limiters. Rehearsal limits are 90 aggregate, 18 sensitive
  auth, four intake and nine onboarding requests. The gateway fails on
  budget exhaustion or any upstream 429. Review totals with the flow results.
- Require a passing job and the owned-resource cleanup receipt. Docker output,
  mail, browser errors, and process logs stay in ephemeral scratch. Public
  logs carry fixed phase outcomes and safe build identifiers only. No raw
  mail, cookies, traces or screenshots are published. Job cancellation may
  interrupt the cleanup report. The runner VM is disposable, and a missing
  receipt leaves acceptance pending.

Follow [fresh synthetic staging](V2-10_FRESH_SYNTHETIC_STAGING.md) for release
gates. This rehearsal establishes private production-build evidence only.
Before public activation, verify the actual hosted frontend build's approved
revision and deployed asset identity, the effective VITE_API_URL and
VITE_SOCKET_URL, and browser requests to the intended hosted HTTPS API and
Socket.IO origin. Record sanitized TLS, CORS, secure-cookie and PWA cache
evidence for those origins under the applicable release approvals. The private
loopback build cannot close this gate. Hosted routing, real email delivery and
historical recovery require separate evidence.

**NO-GO FOR HOSTED DEPLOYMENT until applicable release gates pass.**

**NO-GO FOR REAL CUSTOMER DATA.**
