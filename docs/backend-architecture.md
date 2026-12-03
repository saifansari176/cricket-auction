# Cricbids Backend Architecture

## Decision

Keep the current Firebase + Firestore + Express architecture. Do not introduce SQL Connect/PostgreSQL as part of this work.

This document defines the target structure for incremental backend improvements. It is not permission to change production configuration or deploy.

## Current platform

- Angular application and Angular SSR hosted by Firebase App Hosting.
- Express API in src/server.ts.
- Firebase Authentication for identity.
- Firestore accessed by the server through Firebase Admin SDK.
- Firebase Storage for player, team, and auction images.
- Razorpay for registration payments.

## Target backend boundaries

The Express server should become a small composition root. Feature behavior should live in focused modules with explicit dependencies.

    src/server.ts
    src/server/
      app.ts
      config/
        firebase-admin.ts
        environment.ts
      middleware/
        authenticate.ts
        authorize-auction.ts
        rate-limit.ts
        error-handler.ts
      infrastructure/
        firestore/
          paths.ts
          cache.ts
          transactions.ts
        payments/
          razorpay.ts
      modules/
        identity/
        auctions/
        players/
        teams/
        live-auction/
        public/
        payments/
      shared/
        validation/
        http/
        audit/

The folder names are target boundaries, not a requirement to move every file in one large change. Extract and verify one feature at a time.

## Non-negotiable data and security rules

1. Firestore remains the source of truth; do not create per-auction physical collections or databases.
2. Every auction-owned document remains scoped below auctions/{auctionId} unless an existing legacy collection must be supported.
3. All protected API requests verify Firebase ID tokens on the server. Never trust a client-supplied UID, role, owner, or access list.
4. Auction access is checked server-side for every operation: admin, owner, or explicitly assigned user only.
5. Public endpoints return explicit field allowlists only. Never return whole Firestore documents by default.
6. Sale, undo, bid, team balance, player status, and other accounting/state transitions must use dedicated transactional commands.
7. Generic CRUD must not write critical auction collections or server-owned fields.
8. Public player registration remains usable without login. Its upload and abuse controls must not break the existing registration flow.
9. Public watch, live-screen, overlay, and player-registration routes must continue to work.
10. Keep Firestore reads/writes bounded. Do not add duplicate reads, collection scans, or per-item reads without a measured need.
11. Do not change Firestore or Storage rules until emulator tests cover the current intended public and authenticated flows.
12. Never log credentials, tokens, OTPs, payment secrets, full payment identifiers, or unnecessary player PII.

## Incremental implementation sequence

### Phase 0 — Baseline and contracts

- Preserve the current production behavior as the baseline.
- Inventory every frontend call to the generic /api/data endpoint.
- Classify each collection/action as public read, authenticated read, ordinary write, or privileged command.
- Record the response fields and authorization rules expected by each public route.
- Add backend API test infrastructure before changing security-sensitive behavior.

### Phase 1 — Establish backend foundations

- Extract Firebase Admin and Razorpay initialization into dedicated infrastructure modules.
- Centralize authentication, auction authorization, request validation, and error handling.
- Keep route URLs and response contracts unchanged.
- Add tests for token handling, active-user checks, owner/admin/assigned-user access, and cross-auction denial.

### Phase 2 — Protect critical auction writes

- Inventory and migrate generic writes for players, teams, bids, and live state to explicit feature commands.
- Allowlist generic CRUD actions and fields for the remaining safe use cases.
- Keep bid, sold, unsold, undo, and reconciliation invariants transactional.
- Add regression tests proving generic requests cannot bypass those commands.

### Phase 3 — Identity and public API hardening

- Provide a dedicated self-profile bootstrap flow; a user may create only their own standard profile.
- Keep initial admin provisioning controlled and separate from public signup.
- Review mobile-number duplicate checks and public registration responses for enumeration risk.
- Improve upload abuse controls without requiring login for public player registration.
- Restrict payment-detail lookup to a verified registration/payment association.
- Make organizer contact visibility an explicit opt-in.

### Phase 4 — Operations and scale

- Replace process-local rate limits with a shared/managed control only after selecting a service that fits the current Firebase deployment and cost constraints.
- Add structured request logs and durable audit events for sensitive business actions.
- Add bounded pagination and indexes based on observed query patterns.
- Make auction deletion recoverable and observable.
- Review App Hosting configuration separately and verify the intended backend before changing deployment settings.

## Definition of done

- Existing Angular build and tests pass.
- Backend integration/security tests pass against Firebase emulators or controlled test doubles.
- Public registration, image upload, payment, watch, live screen, and overlay flows have regression coverage.
- Users cannot access another auction without explicit permission.
- Generic CRUD cannot bypass auction transaction invariants.
- Public responses contain only approved fields.
- No unnecessary Firestore read/write increase is introduced.
- Changes are reviewed on the dedicated branch only; no merge, PR, or production deployment is performed without explicit approval.
