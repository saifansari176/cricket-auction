# Cricbids Backend Architecture & Security Review

**Review date:** 2026-12-02  
**Reviewed baseline:** `master` at commit `6d149161b8fb615da8079293b2b09c25abab94ea`  
**Review branch:** `audit/backend-architecture-security-review-2026-12-02`  
**Review type:** Read-only source-code review; no application code changed.

## Executive summary

Cricbids has a sensible foundation: Angular, an Express server, Firebase Authentication, Firestore through the Admin SDK, Firebase Storage, and Razorpay. The code already includes meaningful safeguards such as default-deny Firestore rules, server-side Firebase token verification, auction-scoped authorization, sanitized public responses, and Firestore transactions for key auction operations.

The main architectural risk is that the generic `/api/data` endpoint is still a broad document CRUD interface alongside purpose-built transactional endpoints. That weakens the consistency guarantees of the dedicated auction APIs. There is also a likely account-provisioning defect: the API rejects a newly authenticated user whose Firestore profile does not yet exist, before the self-profile creation branch can run.

**Overall assessment:** Good foundation, but not yet at the level I would recommend for a growing multi-tenant production auction platform without addressing the high-priority findings below.

This is a source review, not a penetration test. Findings are based on the checked-in code and configuration. No live Firebase project, production IAM, Cloud Secret Manager, deployed Cloud Run settings, traffic, or payment dashboard was inspected.

## Scope reviewed

- Express/Angular SSR backend: `src/server.ts`
- Firestore rules: `firestore.rules`
- Storage rules: `storage.rules`
- Firebase/App Hosting configuration: `firebase.json`, `apphosting.yaml`, `cors.json`
- Angular Firebase/API client: `src/app/core/services/firestore.service.ts`
- Authentication and profile lifecycle: `src/app/core/services/auth.service.ts`
- Auction business logic: `src/app/core/services/auction.service.ts`
- Player/team services: `src/app/core/services/player.service.ts`, `team.service.ts`
- Payment client and server endpoints: `payment.service.ts`, `src/server.ts`
- Existing test inventory and package scripts.

## Findings

### P1 — High priority

#### 1. Generic CRUD can bypass the transactional auction workflows

**Evidence**
- `src/server.ts:412-436`: the generic data handler authorizes a collection path and then obtains a Firestore collection reference.
- `src/server.ts:492-595`: generic `add`, `set`, `update`, `delete`, and `createIfNoMatchingField` actions write directly through the Admin SDK.
- `src/server.ts:865-935`: the dedicated sale endpoint correctly updates the bid, player, and team in one transaction.
- `src/app/core/services/auction.service.ts`: several business operations still call the generic Firebase service.

**Risk**

A user who has access to an auction can write directly to its player, team, bid, or live-state documents through generic CRUD. For example, a generic update can change a player's sold status or a team's remaining points without running the checks and coordinated writes in the dedicated sale endpoint. The sale transaction itself is good, but it is not the only available write path.

This is primarily a data-integrity and auditability risk. It can produce mismatched player status, bid history, team balance, and player counts.

**Recommendation**
- Define an explicit allowlist of generic-readable collections and actions.
- Remove generic write access to critical auction collections and fields.
- Route sale, undo, sold-status changes, reconciliation, and live-state transitions through purpose-built server commands.
- Validate immutable and server-owned fields on every command.
- Add regression tests proving a generic API request cannot mutate sale/accounting fields.

#### 2. New-user profile creation appears blocked by the backend authorization order

**Evidence**
- `src/server.ts:331-357`: `authorizeDataRequest` verifies the token, loads `users/{uid}`, and rejects the request when the profile does not exist or is not active.
- `src/server.ts:473-490`: the generic data handler contains a later branch intended to create a missing self-profile with role `user`.
- `src/app/core/services/auth.service.ts:25-35` and `112-145` (approx.): auth-state handling calls `loadOrCreateProfile`; registration also writes the profile after Firebase Auth account creation.

**Risk**

The missing-profile rejection occurs before the later self-profile creation logic. A newly authenticated account with no Firestore user document therefore cannot reach the code that creates its profile. The auth-state callback catches the failure and sets the app user to null. This appears to affect email registration and first-time Google/phone sign-ins unless a profile is provisioned through another path beforehand.

The registration comment says the first account is assigned admin, but the visible self-profile creation path sets a missing profile to role `user`; no safe first-admin bootstrap mechanism was identified in the reviewed paths.

**Recommendation**
- Introduce a dedicated, narrowly scoped profile-bootstrap flow that can only create the authenticated caller's own profile.
- Default all self-created profiles to a standard, inactive or approval-pending role as appropriate; never trust a role supplied by the browser.
- Provision the initial admin through a controlled one-time deployment/bootstrap process, not a race-prone “first signup wins” check.
- Add tests for first signup, returning login, disabled user, Google sign-in, phone sign-in, and attempted self-promotion.

#### 3. Server-side validation is not consistently schema-based

**Evidence**
- `src/server.ts:108-116`: `FirestoreRequest` accepts a generic collection, action, field, id, and arbitrary object data.
- `src/server.ts:412-436`: the request path is converted into a Firestore collection reference.
- `src/server.ts:534-568`: generic writes use the supplied payload with limited collection-specific protection.

**Risk**

The backend relies heavily on authorization and a few special cases rather than validating each document type and allowed field set. A valid auction manager can submit unexpected fields or malformed values to documents in an auction they manage. This increases the chance of corrupting business data and makes future feature additions riskier.

**Recommendation**
- Validate every request with explicit schemas (for example, Zod or an equivalent validator).
- Use per-command DTOs and reject unknown fields.
- Validate numeric bounds, enum values, string lengths, IDs, and cross-document relationships server-side.
- Keep server-owned fields such as sale state, payment state, ownership, balances, and audit timestamps out of generic client payloads.

### P2 — Medium priority

#### 4. Public registration image uploads can be abused for storage-cost exhaustion

**Evidence**
- `storage.rules`: anonymous `create` is allowed for objects under the `players` folder, subject to a 5 MB limit, accepted MIME metadata, and UUID-shaped filenames.
- `src/app/core/services/storage.service.ts`: the browser uploads directly to Firebase Storage.
- `src/server.ts:710-795`: the registration endpoint validates the final photo URL and registration state, but the upload itself is a separate anonymous Storage operation.

**Risk**

An unauthenticated caller can upload many files to the public `players` folder without completing a registration. MIME type and filename checks are useful but do not prove that the uploaded bytes are a valid image. The rule is not tied to an auction, a valid registration session, or an App Check assertion.

**Recommendation**
- Prefer a short-lived server-authorized upload flow scoped to a specific auction and registration attempt.
- Enable Firebase App Check and enforce it where supported; also verify App Check tokens on custom public APIs if adopted for those APIs.
- Enforce upload quotas and lifecycle cleanup for abandoned uploads.
- Validate image bytes/content server-side where practical, not only client MIME metadata.
- Consider per-auction object paths and a maximum number of uploads per registration session.

#### 5. Public registration checks expose a mobile-number existence oracle

**Evidence**
- `src/server.ts:685-708`: the public registration-check endpoint accepts a mobile number and returns `mobileRegistered`.
- `src/server.ts:710-795`: the registration endpoint also returns a duplicate-mobile error.
- Rate limits are maintained in a process-local in-memory map near the top of `src/server.ts`.

**Risk**

The endpoint confirms whether a supplied 10-digit mobile number is registered for an auction. That can be used to enumerate participant phone numbers, especially if requests can be distributed across IPs or instances.

**Recommendation**
- Avoid returning a direct boolean tied to a submitted phone number where the UX can be achieved with a less revealing response.
- Add App Check, stronger abuse detection, and monitoring.
- Consider OTP verification before revealing or acting on duplicate registration state.
- Keep the response generic where possible.

#### 6. Rate limiting is per-process, not shared across deployed instances

**Evidence**
- `src/server.ts:35-84`: rate-limit counters are held in a local JavaScript `Map`.
- `apphosting.yaml`: App Hosting/Cloud Run configuration allows scaling beyond a single instance (max instances is currently commented out).

**Risk**

Counters are reset on process restart and are not shared between instances. Requests distributed across multiple instances can exceed the intended aggregate limit. Depending on proxy/IP configuration, clients may also be grouped under an unexpected source IP.

**Recommendation**
- Move public endpoint limits to a shared store or managed edge protection layer.
- Configure and verify Express proxy trust settings for the actual App Hosting/Cloud Run topology before relying on `req.ip`.
- Add separate limits for registration checks, registration submissions, payment order creation, payment verification, and payment-detail lookups.
- Alert on sustained abuse and rate-limit saturation.

#### 7. Payment-detail lookup has broader public access than necessary

**Evidence**
- `src/server.ts:1350-1378`: `/api/payment-details` is unauthenticated and accepts a payment ID plus auction ID; it checks that the payment is captured and that its order belongs to the auction, then returns the captured amount.
- `src/app/core/services/payment.service.ts`: the browser calls this endpoint for legacy payment reporting.

**Risk**

The endpoint does not verify that the caller owns a registration record associated with that payment. A payment ID is not normally guessable, so this is not equivalent to an unauthenticated payment bypass, but it exposes payment metadata to anyone who obtains a valid payment ID.

**Recommendation**
- Prefer looking up the payment against a stored registration/payment record and return details only when the association is proven.
- Restrict the legacy lookup to an authenticated admin/auction manager where feasible, or replace it with a one-time registration reference.
- Ensure payment IDs are never logged or exposed unnecessarily.

#### 8. Public auction directory exposes organizer contact details

**Evidence**
- `src/server.ts:615-650`: `/api/public/auctions` returns `organizerContact` for every listed auction.
- `src/server.ts:150-175` (approx.): the public auction sanitizer also includes `organizerContact`.

**Risk**

Organizer contact numbers/details are public for every auction returned by the directory. This may be intended, but it should be an explicit organizer opt-in rather than an accidental side effect of publishing an auction.

**Recommendation**
- Add a separate `publicOrganizerContactEnabled` flag and default it to false.
- Return contact details only when the organizer has explicitly enabled public display.
- Document which player, team, organizer, and auction fields are public.

#### 9. Auction deletion is a multi-step destructive operation without a recovery workflow

**Evidence**
- `src/server.ts:635-683` (approx.): auction deletion removes subcollections and legacy records in batches, then deletes the auction document.

**Risk**

Deletion spans multiple batches and collections; it is not a single atomic operation. A process failure can leave a partially deleted auction. There is no visible soft-delete, deletion job state, or restore mechanism in this route.

**Recommendation**
- Prefer soft deletion followed by a background deletion job.
- Record who requested deletion, when, and the job state.
- Provide a backup/restore process and a confirmation/recovery window.
- Make deletion idempotent and observable.

#### 10. Storage read access is public for all objects in selected folders

**Evidence**
- `storage.rules`: `allow get: if folder in ['players', 'teams', 'auction'];`

**Risk**

Any object in those top-level folders can be fetched by a caller who knows its path. This is consistent with public logos/player images, but it means privacy cannot be achieved by hiding a download URL alone.

**Recommendation**
- Confirm that every image in these folders is intended for public display.
- Separate private uploads from public assets.
- Use private paths and authenticated reads for any future identity documents or sensitive attachments.

#### 11. Firebase App Hosting configuration contains duplicate backend entries

**Evidence**
- `firebase.json`: two App Hosting entries use the same `backendId` (`cricket-auction`) but different `rootDir` values (`./` and `/`).

**Risk**

This configuration is ambiguous and may lead to confusing deployment behavior or maintenance mistakes.

**Recommendation**
- Confirm the intended App Hosting backend configuration and retain one canonical entry.
- Verify deploy behavior in a non-production preview before changing the file.

### P3 — Improvement opportunities

#### 12. Backend-specific automated tests are not evident

**Evidence**
- `package.json` exposes Angular build and test scripts.
- The repository contains frontend service/component specs, but no dedicated Express API integration/security test suite for `src/server.ts` was identified in the reviewed tree.

**Risk**

Authorization rules, public data sanitization, payment verification, registration abuse controls, and transactional auction commands can regress without being caught by automated tests.

**Recommendation**
Create an API test suite using the Firebase Emulator Suite and mocked Razorpay responses. At minimum cover:
- unauthenticated vs authenticated vs inactive users;
- admin, owner, and assigned-user access boundaries;
- cross-auction read/write attempts;
- forbidden generic writes to sale/accounting fields;
- duplicate and concurrent registrations;
- sale/undo concurrency and team balance invariants;
- public response field allowlists;
- payment signature, order, amount, and replay cases;
- storage upload policy and public/private access.

#### 13. Operational observability and audit history should be stronger

**Evidence**
- `src/server.ts` uses console logging for selected failures; no centralized request correlation or durable business audit log was identified in the reviewed paths.

**Recommendation**
- Add structured logs with request ID, user UID, auction ID, action, outcome, and duration. Never log passwords, OTPs, authorization headers, payment secrets, or unnecessary player PII.
- Add durable audit events for auction creation/deletion, access assignment, player edits, team changes, sale, undo, payment verification, and user activation/role changes.
- Add error monitoring and alerts for repeated authorization failures, payment failures, rate limiting, and failed deletion/reconciliation jobs.

#### 14. Query scalability and cost should be measured

**Evidence**
- `src/server.ts:615-650`: the public auction directory reads all auction documents and then reads one live-state document per auction.
- `src/app/core/services/firestore.service.ts`: generic `getAll` returns whole collections; frontend list services use collection-wide reads.
- `firestore.indexes.json` is currently minimal/empty.

**Risk**

As the number of auctions, players, teams, and bids grows, full-collection reads increase latency and Firestore costs. The public auction directory performs an additional read per auction.

**Recommendation**
- Add cursor-based pagination and bounded query APIs.
- Maintain a small public auction summary document/collection updated on relevant changes.
- Add indexes based on measured query patterns.
- Add load tests using realistic auction sizes before increasing traffic.

## Positive controls already present

- Firebase ID tokens are verified server-side; revoked tokens are checked with `verifyIdToken(..., true)`.
- User profiles must be active for protected generic data requests.
- Auction access is checked server-side using owner/authorized-user information.
- Firestore rules deny direct browser reads/writes by default, except the narrowly scoped live-state document.
- Public API responses use field allowlists rather than returning complete Firestore documents.
- The sale operation uses a Firestore transaction and checks the current player, current highest-bidding team, bid amount, team points, and player limit.
- Public registration uses server-side validation, a transaction for duplicate/player-limit checks, and verifies captured Razorpay payments against the order and configured amount.
- Razorpay secrets are referenced through runtime Secret Manager configuration in `apphosting.yaml`.
- Storage uploads have size, MIME metadata, and UUID filename checks.

These controls should be retained while the findings are addressed.

## Recommended remediation order

| Order | Workstream | Priority | Exit criteria |
|---|---|---|---|
| 1 | Lock down generic CRUD | P1 | Critical auction fields cannot be changed outside approved commands; tests prove it |
| 2 | Fix profile bootstrap | P1 | New email/Google/phone users can create only their own standard profile; no client admin escalation |
| 3 | Add server schemas and path allowlists | P1 | Unknown paths, actions, fields, and invalid values are rejected |
| 4 | Protect public uploads and registration checks | P2 | App Check/abuse controls, scoped uploads, no easy mobile enumeration |
| 5 | Shared rate limiting and monitoring | P2 | Limits work across instances; logs/alerts are operational |
| 6 | Payment lookup and public data privacy | P2 | Payment metadata and organizer contacts are disclosed only when authorized/opted in |
| 7 | Deletion lifecycle, tests, and scalability | P2/P3 | Recoverable deletion, API regression suite, pagination, measured query costs |

## Architecture recommendation

Do **not** migrate away from Firebase or rewrite the backend just to change frameworks. The existing Firebase + Express architecture is appropriate for Cricbids at its current stage.

The recommended target is a modular Express backend with clear boundaries:

1. **Identity & access module** — token verification, profile lifecycle, admin/owner/assigned-user policies.
2. **Auction module** — auction lifecycle, access assignments, settings, deletion.
3. **Player & team module** — validated CRUD, registration, categories, image references.
4. **Live auction module** — live state, bids, sale, undo, reconciliation; all critical changes transactional.
5. **Payments module** — order creation, webhook/reconciliation strategy, payment-to-registration association.
6. **Public API module** — explicit response DTOs, privacy allowlists, abuse protection.
7. **Audit/operations module** — durable audit events, request correlation, metrics, alerts.

Keep Firestore as the data store, but make the server the single authority for business-critical writes.

## Verification limitations and next steps

- This branch contains documentation only; no runtime code was changed.
- No build or automated tests were run because this review did not modify the application and the GitHub source connector does not provide the deployed runtime or local Firebase emulator.
- Before remediation, validate the findings against a local Firebase Emulator Suite and a non-production Firebase project.
- Review production IAM/service-account permissions, App Check configuration, Cloud Run proxy settings, Secret Manager bindings, Firestore indexes, backups, and actual deployed Storage/Firestore rules separately.
- Treat P1 findings as blockers for a broader public rollout until fixed and tested.
