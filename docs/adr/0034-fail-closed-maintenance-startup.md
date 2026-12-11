# ADR 0034: Fail-closed backend maintenance startup

Status: Proposed for independent review.

## Decision

The backend process chooses its operating mode before importing the application, Socket.IO or runtime persistence. In maintenance it runs only a small HTTP listener. GET and HEAD on /health/live return maintenance liveness and, when configured, the full deployment SHA. Application requests, /health/ready, Socket.IO polling and protocol upgrades receive 503. There is no request-level override.

Production requires EKAVIO_OPERATING_MODE=maintenance or normal and a full deployment SHA. Render provides RENDER_GIT_COMMIT. Outside Render, the deployment mechanism sets EKAVIO_DEPLOYMENT_REVISION from the immutable artifact. Render's runtime markers also require NODE_ENV=production. Local development and tests default to normal only outside Render and accept only loopback or the established Compose postgres hostname.

Normal production additionally requires EKAVIO_NORMAL_RELEASE=<revision>:<migration-inventory-sha256>. The inventory hash covers sorted UTF-8 lines of migration filename, one ASCII space, canonical SHA-256 and LF. With the existing migration reader, the process computes all checksums, verifies the contiguous inventory through 024, and checks the complete ledger on a bounded read-only connection. The runtime is imported and listens only after the check succeeds. Startup never applies migrations.

Each start rechecks approval, revision and ledger. Reusing the approval restarts the same approved revision on the same verified schema. A new revision or changed inventory requires fresh approval. Missing approval, changed ledger or an unreachable database leaves the process closed. This is a startup check, not a live database lock. Schema changes require a new freeze even if a process already passed startup. Entering a controlled outage requires removing EKAVIO_NORMAL_RELEASE, selecting maintenance mode, and obtaining provider lifecycle evidence that previously authorized instances have drained and cannot return.

This gate covers the processes that contain it. It cannot block a previous unguarded revision, other database clients or fallback to an unguarded artifact. Independent ingress restriction on Render Free remains unproved. See the operator runbook for the additional closure and activation gates.
