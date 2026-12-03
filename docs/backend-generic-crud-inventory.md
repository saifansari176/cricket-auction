# Generic Firestore API Usage Inventory

**Branch:** backend/structure-hardening-2026-12-03  
**Baseline:** master at 6d149161b8fb615da8079293b2b09c25abab94ea  
**Purpose:** Identify existing generic CRUD callers before restricting the API. This is a source inventory, not a complete runtime call trace.

## Current transport

The Angular FirebaseService sends all generic operations to Express through POST /api/data/{action}/{collectionPath}. The server uses the Firebase Admin SDK. The legacy POST /api/firestore route is also retained for cached older browser bundles.

Generic actions currently include getAll, getById, getOneByField, add, set, update, delete, and createIfNoMatchingField.

## Confirmed write paths that need migration or explicit policy

### Auction documents

AuctionService uses generic add/update/set for auction creation, settings, public visibility, registration settings, player form settings, and access assignment. These operations must remain available only to the owner/admin/assigned-user policy, with server-owned fields protected.

### Players

PlayerService uses generic update for player edits and category/base-bid changes, and generic delete for player removal. Public unauthenticated registration already uses dedicated public registration endpoints. Mark-unsold and mark-available use dedicated commands.

### Teams

TeamService uses generic createIfNoMatchingField for team creation, generic update for team edits, generic delete for team removal, and currently updates player sale-related fields when deleting a team. That team deletion flow needs a dedicated transactional or explicitly coordinated backend command before generic player writes are restricted.

### Bids and live state

AuctionService currently uses generic set/add for bid records, generic set for liveState/current, and generic delete for bid cleanup/deletion workflows. Dedicated server endpoints already exist for selected sale, undo, player status, reconciliation, and synchronization operations. The remaining generic bid/live-state writes must be mapped to the exact user flows before any restriction is applied.

### User profiles and preferences

AuthService uses generic set for self-profile creation/update and admin user management. AuctionService uses generic set/delete for a user's active-auction preference. These require separate self-profile, admin-user, and self-preference policies; they must not share a broad users collection permission.

## Immediate safety conclusion

Do not simply block all generic writes to players, teams, bids, or liveState yet. Existing application flows still depend on some of those writes. First move each critical operation to a dedicated API command, preserve the existing request/response behavior, and add regression tests. Only then narrow the generic endpoint.

## Required regression coverage before restrictions

- Create/edit/delete player, including category/base-bid changes.
- Create/edit/delete team, including cleanup of players and bid history.
- Create auction, update settings, and assign Full Access.
- Add/update/delete bid and live-state updates used by the live auction UI.
- Sold, unsold, undo, team reconciliation, and bid synchronization.
- New user profile creation, returning login, admin user management, and active-auction preferences.
- Public player registration with and without login.
- Public watch, live-screen, overlay, and public player list.
- Cross-auction access denial and generic attempts to change server-owned fields.
