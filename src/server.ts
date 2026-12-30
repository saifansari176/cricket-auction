import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import 'dotenv/config';
import express from 'express';
import Razorpay from 'razorpay';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { applicationDefault, cert, getApps, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getStorage as getAdminStorage } from 'firebase-admin/storage';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();
const serviceAccountFile = process.env['FIREBASE_SERVICE_ACCOUNT_FILE'];
const serviceAccount = process.env['FIREBASE_SERVICE_ACCOUNT_JSON'] ||
  (serviceAccountFile ? readFileSync(serviceAccountFile, 'utf8') : '');
const adminApp = getApps()[0] || initializeAdminApp({
  credential: serviceAccount ? cert(JSON.parse(serviceAccount)) : applicationDefault()
});
const firestore = getFirestore(adminApp);
const auctionStorageBucket = getAdminStorage(adminApp).bucket('saifcricketauction.firebasestorage.app');
const razorpayKeyId = process.env['RAZORPAY_KEY_ID'];
const razorpayKeySecret = process.env['RAZORPAY_KEY_SECRET'];
const razorpay = razorpayKeyId && razorpayKeySecret
  ? new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret })
  : null;

app.use(express.json());
const publicAuctionsCache = new Map<string, { expiresAt: number; value: unknown }>();
const publicAuctionsCacheKey = 'public-auctions-v1';
const publicAuctionsCacheTtlMs = 30_000;
const publicDataCache = new Map<string, { expiresAt: number; value: unknown }>();
const publicDataCacheTtlMs = 5_000;
const publicDataCacheMaxEntries = 200;
const maxCategoryTransactionWrites = 500;

const publicApiAttempts = new Map<string, { count: number; resetAt: number }>();
const publicApiAttemptsMaxEntries = 10_000;

/** Remove only expired counters; never evict active limits to make room for a new IP. */
function pruneExpiredRateLimitEntries(now: number): void {
  for (const [key, entry] of publicApiAttempts) {
    if (entry.resetAt <= now) publicApiAttempts.delete(key);
  }
}

/** Lightweight per-instance abuse protection for anonymous public endpoints. */
function publicRateLimit(
  bucket: string,
  limit: number,
  windowMs: number,
  message = 'Too many requests. Please try again later.'
): express.RequestHandler {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    let current = publicApiAttempts.get(key);

    if (publicApiAttempts.size >= publicApiAttemptsMaxEntries) {
      pruneExpiredRateLimitEntries(now);
      current = publicApiAttempts.get(key);
    }

    // Fail closed for new keys at capacity rather than evicting active counters
    // and allowing clients to bypass their existing rate limits.
    if (!current && publicApiAttempts.size >= publicApiAttemptsMaxEntries) {
      res.set('Retry-After', '60');
      res.status(503).json({ error: 'Request protection is temporarily at capacity. Please try again shortly.' });
      return;
    }

    if (!current || current.resetAt <= now) {
      publicApiAttempts.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (current.count >= limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((current.resetAt - now) / 1000))));
      res.status(429).json({ error: message });
      return;
    }

    current.count += 1;
    next();
  };
}

function clearPublicDataCache(auctionId?: string | string[] | null): void {
  // Express route params can be typed as string | string[].
  // A route with one :auctionId segment should provide one value; if the
  // shape is unexpected, clear the cache entirely rather than risk stale data.
  const normalizedAuctionId = Array.isArray(auctionId)
    ? (auctionId.length === 1 ? auctionId[0] : null)
    : auctionId;

  if (!normalizedAuctionId) {
    publicDataCache.clear();
    publicAuctionsCache.delete(publicAuctionsCacheKey);
    return;
  }

  for (const key of publicDataCache.keys()) {
    const cachedRequest = JSON.parse(key) as { collection?: string };
    const collection = cachedRequest.collection || '';
    if (collection === 'auctions'
      || collection === `auctions/${normalizedAuctionId}`
      || collection.startsWith(`auctions/${normalizedAuctionId}/`)) {
      publicDataCache.delete(key);
    }
  }
  publicAuctionsCache.delete(publicAuctionsCacheKey);
}

function removeExpiredPublicDataCacheEntries(now: number): void {
  for (const [key, entry] of publicDataCache) {
    if (entry.expiresAt <= now) publicDataCache.delete(key);
  }
}

function getPublicDataCacheResult(key: string): { found: boolean; value?: unknown } {
  const now = Date.now();
  removeExpiredPublicDataCacheEntries(now);
  const entry = publicDataCache.get(key);
  if (!entry) return { found: false };

  publicDataCache.delete(key);
  publicDataCache.set(key, entry);
  return { found: true, value: entry.value };
}


type FirestoreRequest = {
  action: 'getAll' | 'getById' | 'getOneByField' | 'add' | 'set' | 'update' | 'delete' | 'createIfNoMatchingField';
  collection: string;
  id?: string;
  field?: string;
  value?: unknown;
  data?: Record<string, unknown>;
};

type AuctionOwnerData = {
  createdBy?: unknown;
  createdByEmail?: unknown;
  authorizedUserIds?: unknown;
};

function canAccessAuction(user: DecodedIdToken, auction: AuctionOwnerData | undefined): boolean {
  if (auction?.['createdBy'] === user.uid) return true;
  if (Array.isArray(auction?.['authorizedUserIds']) && auction['authorizedUserIds'].includes(user.uid)) return true;
  return user.email_verified === true
    && typeof user.email === 'string'
    && typeof auction?.['createdByEmail'] === 'string'
    && auction['createdByEmail'].toLowerCase() === user.email.toLowerCase();
}

function collectionReference(path: string) {
  const segments = path.split('/').filter(Boolean);
  if (!segments.length || segments.length % 2 === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('Invalid collection path.');
  }
  return firestore.collection(path);
}

/** Returns only explicitly approved fields; new Firestore fields stay private by default. */
function pickPublicFields(
  data: Record<string, unknown>,
  allowedFields: readonly string[]
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (Object.prototype.hasOwnProperty.call(data, field)) safe[field] = data[field];
  }
  return safe;
}

const publicPlayerFormFields = [
  'photo', 'lastName', 'jerseyNumber', 'playerType', 'currentTeam',
  'category', 'tshirtSize', 'trouserSize', 'note', 'baseBid'
] as const;

function publicPlayerFormSettings(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const settings = value as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const section of ['addPlayer', 'registration'] as const) {
    const sectionValue = settings[section];
    if (!sectionValue || typeof sectionValue !== 'object' || Array.isArray(sectionValue)) continue;
    const safeSection: Record<string, unknown> = {};
    for (const field of publicPlayerFormFields) {
      const fieldValue = (sectionValue as Record<string, unknown>)[field];
      if (typeof fieldValue === 'boolean') safeSection[field] = fieldValue;
    }
    safe[section] = safeSection;
  }
  return safe;
}

function publicAuction(data: Record<string, unknown>) {
  const safe = pickPublicFields(data, [
    'id', 'auctionName', 'auctionDate', 'logo', 'organizerName', 'organizerContact',
    'pointsPerTeam', 'playersPerTeam', 'basePlayerPrice', 'bidIncrement',
    'bidIncreaseBy', 'registrationLinkEnabled',
    'registrationPaymentEnabled', 'registrationPaymentAmount',
    'publicLiveViewEnabled', 'publicPlayerListEnabled', 'publicPlayerListSlug', 'isActive'
  ]);
  const playerFormFields = publicPlayerFormSettings(data['playerFormFields']);
  if (playerFormFields) safe['playerFormFields'] = playerFormFields;
  return safe;
}

function publicPlayer(data: Record<string, unknown>) {
  return pickPublicFields(data, [
    'id', 'auctionId', 'firstName', 'lastName', 'jerseyNumber', 'playerType',
    'currentTeam', 'categoryId', 'categoryName', 'photo', 'baseBid',
    'bidIncreaseBy', 'status', 'teamId', 'soldAmount', 'soldToTeamId', 'soldPrice'
  ]);
}

function publicBid(data: Record<string, unknown>) {
  return pickPublicFields(data, [
    'id', 'auctionId', 'playerId', 'playerName', 'teamId', 'teamName',
    'bidAmount', 'jerseyNumber', 'sold', 'soldDate', 'photoUrl'
  ]);
}

function publicTeam(data: Record<string, unknown>) {
  return pickPublicFields(data, [
    'id', 'auctionId', 'logo', 'teamName', 'totalPoints',
    'remainingPoints', 'playerLimit', 'playersBought'
  ]);
}

function publicCategory(data: Record<string, unknown>) {
  return pickPublicFields(data, ['id', 'auctionId', 'name', 'basePrice', 'maximumBid', 'bidIncreaseBy']);
}

function publicLiveState(data: Record<string, unknown>) {
  const safe = pickPublicFields(data, [
    'id', 'currentPlayerId', 'currentBid', 'highestTeamId',
    'status', 'lastAction', 'updatedAt'
  ]);
  const resultEvent = data['resultEvent'];
  if (resultEvent && typeof resultEvent === 'object' && !Array.isArray(resultEvent)) {
    safe['resultEvent'] = pickPublicFields(resultEvent as Record<string, unknown>, [
      'id', 'action', 'playerName', 'playerPhoto', 'teamName', 'bidAmount'
    ]);
  }
  return safe;
}

function publicResponse(collection: string, entry: Record<string, unknown>): Record<string, unknown> {
  if (collection === 'auctions') return publicAuction(entry);
  const segments = collection.split('/').filter(Boolean);
  const subcollection = segments[0] === 'auctions' ? segments[2] : '';
  if (subcollection === 'teams') return publicTeam(entry);
  if (subcollection === 'players') return publicPlayer(entry);
  if (subcollection === 'bids') return publicBid(entry);
  if (subcollection === 'categories') return publicCategory(entry);
  if (subcollection === 'liveState') return publicLiveState(entry);
  return {};
}

function cachePublicDataResult(req: express.Request, body: FirestoreRequest, value: unknown): void {
  if (req.headers.authorization) return;
  if (!['getAll', 'getById', 'getOneByField'].includes(body.action)) return;
  const cacheKey = JSON.stringify({
    action: body.action,
    collection: body.collection,
    id: body.id,
    field: body.field,
    value: body.value
  });
  const now = Date.now();
  removeExpiredPublicDataCacheEntries(now);
  publicDataCache.delete(cacheKey);
  while (publicDataCache.size >= publicDataCacheMaxEntries) {
    const oldestKey = publicDataCache.keys().next().value;
    if (oldestKey === undefined) break;
    publicDataCache.delete(oldestKey);
  }
  publicDataCache.set(cacheKey, { expiresAt: now + publicDataCacheTtlMs, value });
}

class CategoryTransactionWriteLimitError extends Error {}

async function updatePlayersWithBulkWriter(
  players: QueryDocumentSnapshot[],
  update: Record<string, string | number>
): Promise<void> {
  const writer = firestore.bulkWriter();
  try {
    await Promise.all(players.map((player) => writer.update(player.ref, update)));
  } finally {
    await writer.close();
  }
}

function isPlayerPhotoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && url.hostname === 'firebasestorage.googleapis.com'
      && url.pathname.startsWith('/v0/b/saifcricketauction.firebasestorage.app/o/players%2F');
  } catch {
    return false;
  }
}

function auctionIdFromCollection(path: string): string | null {
  const segments = path.split('/').filter(Boolean);
  return segments[0] === 'auctions' && segments.length >= 2 ? segments[1] : null;
}

async function authenticatedUser(req: express.Request) {
  const header = req.header('authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  // Reject revoked tokens and disabled Firebase accounts on protected requests.
  return getAdminAuth(adminApp).verifyIdToken(header.slice(7), true);
}

/** Authorizes the collection rather than trusting a client supplied user id. */
async function authorizeDataRequest(req: express.Request, body: FirestoreRequest) {
  const user = await authenticatedUser(req);
  const auctionId = auctionIdFromCollection(body.collection);

  if (!user && body.action === 'getAll' && auctionId) {
    const auction = await firestore.doc(`auctions/${auctionId}`).get();
    const data = auction.data();
    const subcollection = body.collection.split('/').filter(Boolean)[2];
    // The public watch page continues to show tournament reports when the live
    // card is disabled. These collections are returned through strict public
    // field allowlists in publicResponse().
    if (['teams', 'players', 'bids'].includes(subcollection)) return null;
    if (data?.['publicPlayerListEnabled'] === true && subcollection === 'players') return null;
    if (data?.['registrationLinkEnabled'] === true && subcollection === 'categories') return null;
  }
  if (!user && body.action === 'getById' && auctionId && body.collection.endsWith('/liveState')) {
    const auction = await firestore.doc(`auctions/${auctionId}`).get();
    if (auction.data()?.['publicLiveViewEnabled'] === true) return null;
  }
  if (!user && body.action === 'getById' && body.collection === 'auctions' && body.id) {
    const auction = await firestore.doc(`auctions/${body.id}`).get();
    // A public watch URL remains valid when its live-view toggle is off.
    // The handler returns only the publicAuction() allowlist for this document.
    if (auction.exists) return null;
  }
  if (!user && body.action === 'getOneByField' && body.collection === 'auctions' && body.field === 'publicPlayerListToken') return null;

  if (!user) throw new Error('Authentication is required.');

  const profile = await firestore.doc(`users/${user.uid}`).get();

  // Let an authenticated user check only their own profile during recovery.
  // This distinguishes an incomplete signup from an existing account without
  // exposing another user's profile or allowing inactive users into the app.
  if (body.collection === 'users' && body.id === user.uid && body.action === 'getById') return user;

  // Allow first-time sign-in methods to create only their own missing profile.
  // The request handler forces role=user and active=true for this bootstrap.
  const isOwnProfileBootstrap = body.collection === 'users'
    && body.id === user.uid
    && body.action === 'set'
    && !profile.exists;
  if (isOwnProfileBootstrap) return user;

  if (!profile.exists || profile.data()?.['active'] !== true) throw new Error('This user account is inactive.');
  if (body.collection === 'auctions' && body.action === 'getAll') return user;
  const isAdmin = profile.data()?.['role'] === 'admin';
  if (isAdmin) return user;

  if (body.collection === 'auctions'
    && body.id
    && ['getById', 'update'].includes(body.action)) {
    const auction = await firestore.doc(`auctions/${body.id}`).get();
    if (canAccessAuction(user, auction.data())) return user;
  }
  if (body.collection === 'users' && body.id === user.uid && ['getById', 'set', 'update'].includes(body.action)) return user;
  if (body.collection === `users/${user.uid}/preferences`
    || body.collection.startsWith(`users/${user.uid}/preferences/`)) return user;
  if (body.collection === 'auctionSettings'
    && body.id === `current_${user.uid}`
    && body.action === 'getById') return user;

  if (auctionId) {
    const auction = await firestore.doc(`auctions/${auctionId}`).get();
    if (canAccessAuction(user, auction.data())) return user;
  }
  if (body.collection === 'auctions' && body.action === 'add') return user;
  throw new Error('You do not have access to this auction.');
}

async function requireAuctionManager(
  req: express.Request,
  auctionId: string
) {
  const header = req.header('authorization') || '';
  if (!header.startsWith('Bearer ')) throw new Error('Authentication is required.');

  const auth = getAdminAuth(adminApp);
  // Verify the JWT signature and standard claims locally before using its UID.
  const user = await auth.verifyIdToken(header.slice(7));

  // Keep the revocation/disabled-account check on every protected auction action.
  // Run that Auth lookup alongside the existing Firestore authorization reads so
  // the independent network round trips do not add their durations together.
  const [authUser, [profile, auction]] = await Promise.all([
    auth.getUser(user.uid),
    Promise.all([
      firestore.doc(`users/${user.uid}`).get(),
      firestore.doc(`auctions/${auctionId}`).get()
    ])
  ]);

  if (authUser.disabled) throw new Error('This user account is disabled.');
  if (authUser.tokensValidAfterTime) {
    const tokensValidAfterMs = Date.parse(authUser.tokensValidAfterTime);
    if (!Number.isFinite(tokensValidAfterMs)) {
      throw new Error('Unable to verify Firebase token revocation status.');
    }
    if (user.auth_time * 1000 < tokensValidAfterMs) {
      throw new Error('Firebase ID token has been revoked.');
    }
  }

  if (!auction.exists) throw new Error('Auction not found.');
  if (profile.data()?.['active'] !== true) throw new Error('This user account is inactive.');
  if (profile.data()?.['role'] === 'admin' || canAccessAuction(user, auction.data())) return user;
  throw new Error('You do not have access to this auction.');
}

async function requireAuctionAdmin(req: express.Request, auctionId: string) {
  const header = req.header('authorization') || '';
  if (!header.startsWith('Bearer ')) throw new Error('Authentication is required.');

  const user = await getAdminAuth(adminApp).verifyIdToken(header.slice(7), true);
  const [profile, auction] = await Promise.all([
    firestore.doc(`users/${user.uid}`).get(),
    firestore.doc(`auctions/${auctionId}`).get()
  ]);

  if (!auction.exists) throw new Error('Auction not found.');
  if (profile.data()?.['active'] !== true) throw new Error('This user account is inactive.');
  if (profile.data()?.['role'] !== 'admin') {
    throw new Error('Only administrators can permanently delete auctions.');
  }
  return user;
}

async function deleteCollectionInBatches(collectionPath: string, auctionId?: string): Promise<void> {
  const collection = firestore.collection(collectionPath);

  while (true) {
    const query = auctionId
      ? collection.where('auctionId', '==', auctionId).limit(400)
      : collection.limit(400);
    const snapshot = await query.get();
    if (snapshot.empty) return;

    const batch = firestore.batch();
    snapshot.docs.forEach((document) => batch.delete(document.ref));
    await batch.commit();
  }
}

function firebaseStorageObjectPath(downloadUrl: string): string | null {
  try {
    const url = new URL(downloadUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'firebasestorage.googleapis.com') return null;
    const match = url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match || match[1] !== auctionStorageBucket.name) return null;
    const objectPath = decodeURIComponent(match[2]);
    return objectPath && !objectPath.split('/').some((part) => part === '.' || part === '..')
      ? objectPath
      : null;
  } catch {
    return null;
  }
}

function addAssetUrl(target: Set<string>, value: unknown): void {
  if (typeof value === 'string' && value.startsWith('https://')) target.add(value);
}

async function collectAuctionAssetUrls(auctionId: string): Promise<string[]> {
  const auctionRef = firestore.doc(`auctions/${auctionId}`);
  const [auction, settings, nestedPlayers, nestedTeams, legacyPlayers, legacyTeams] = await Promise.all([
    auctionRef.get(),
    firestore.doc(`auctionSettings/${auctionId}`).get(),
    firestore.collection(`auctions/${auctionId}/players`).get(),
    firestore.collection(`auctions/${auctionId}/teams`).get(),
    firestore.collection('players').where('auctionId', '==', auctionId).get(),
    firestore.collection('teams').where('auctionId', '==', auctionId).get()
  ]);

  const urls = new Set<string>();
  addAssetUrl(urls, auction.data()?.['logo']);
  addAssetUrl(urls, settings.data()?.['logo']);
  for (const snapshot of [nestedPlayers, legacyPlayers]) {
    snapshot.docs.forEach((document) => addAssetUrl(urls, document.data()['photo']));
  }
  for (const snapshot of [nestedTeams, legacyTeams]) {
    snapshot.docs.forEach((document) => addAssetUrl(urls, document.data()['logo']));
  }
  return [...urls];
}

/** Keep a Storage object if any record outside the auction still references it. */
async function isAssetReferencedOutsideAuction(auctionId: string, downloadUrl: string): Promise<boolean> {
  const [players, teams, auctions, settings] = await Promise.all([
    firestore.collectionGroup('players').where('photo', '==', downloadUrl).get(),
    firestore.collectionGroup('teams').where('logo', '==', downloadUrl).get(),
    firestore.collection('auctions').where('logo', '==', downloadUrl).get(),
    firestore.collection('auctionSettings').where('logo', '==', downloadUrl).get()
  ]);

  const belongsToAuction = (document: QueryDocumentSnapshot, collectionName: 'players' | 'teams') => {
    const path = document.ref.path;
    return path.startsWith('auctions/')
      ? path.startsWith(`auctions/${auctionId}/${collectionName}/`)
      : document.data()['auctionId'] === auctionId;
  };
  if (players.docs.some((document) => !belongsToAuction(document, 'players'))) return true;
  if (teams.docs.some((document) => !belongsToAuction(document, 'teams'))) return true;
  if (auctions.docs.some((document) => document.id !== auctionId)) return true;
  if (settings.docs.some((document) =>
    document.id !== auctionId && document.data()['activeAuctionId'] !== auctionId
  )) return true;
  return false;
}

async function deleteAuctionStorageAssets(auctionId: string, urls: string[]): Promise<void> {
  for (const url of urls) {
    const objectPath = firebaseStorageObjectPath(url);
    // Never delete external URLs, objects in another bucket, or unrecognized URL formats.
    if (!objectPath || await isAssetReferencedOutsideAuction(auctionId, url)) continue;
    await auctionStorageBucket.file(objectPath).delete({ ignoreNotFound: true });
  }
}

const handleFirestoreRequest: express.RequestHandler = async (req, res) => {
  const body = req.body as FirestoreRequest;
  try {
    if (!body?.action || !body.collection) throw new Error('Invalid request.');
    const user = await authorizeDataRequest(req, body);
    if (!user
      && ['getAll', 'getById', 'getOneByField'].includes(body.action)
      && ['auctions', 'teams', 'players', 'bids', 'categories', 'liveState'].some((name) =>
        body.collection === 'auctions' || body.collection.includes(`/${name}`)
      )) {
      const cacheKey = JSON.stringify({
        action: body.action,
        collection: body.collection,
        id: body.id,
        field: body.field,
        value: body.value
      });
      const cached = getPublicDataCacheResult(cacheKey);
      if (cached.found) {
        res.set('Cache-Control', 'private, no-cache');
        res.json(cached.value);
        return;
      }
    }
    const records = collectionReference(body.collection);
    const payload = body.data || {};

    // AI cutout metadata and references to protected AI assets are admin-only,
    // even when a non-admin auction manager can edit ordinary player details.
    const playerCollectionMatch = body.collection.match(/^auctions\/([^/]+)\/players$/);
    if (user && playerCollectionMatch
      && ['add', 'set', 'update', 'createIfNoMatchingField'].includes(body.action)) {
      const profile = await firestore.doc(`users/${user.uid}`).get();
      if (profile.data()?.['role'] !== 'admin') {
        const existingPlayer = body.id ? await records.doc(body.id).get() : null;
        const existingData = existingPlayer?.data() || {};
        for (const field of ['originalPhoto', 'aiPhoto']) {
          const requestedValue = Object.prototype.hasOwnProperty.call(payload, field)
            ? payload[field]
            : existingData[field];
          if ((requestedValue || '') !== (existingData[field] || '')) {
            throw new Error('Only administrators can change AI player photos.');
          }
        }
        const requestedPhoto = payload['photo'];
        if (typeof requestedPhoto === 'string'
          && requestedPhoto !== existingData['photo']
          && /\/ai-players%2f/i.test(requestedPhoto)) {
          throw new Error('Only administrators can assign AI-generated player photos.');
        }
      }
    }

    // Never allow a client to assign an auction to a different owner.
    if (body.collection === 'auctions' && body.action === 'add' && user) {
      payload['createdBy'] = user.uid;
      // New auction access is assigned separately through the admin-only access workflow.
      delete payload['authorizedUserIds'];
    }
    if (body.collection === 'auctions' && body.action === 'update' && user) {
      const existingAuction = await records.doc(body.id!).get();
      const existingData = existingAuction.data() || {};
      const profile = await firestore.doc(`users/${user.uid}`).get();
      const isAdmin = profile.data()?.['role'] === 'admin';
      payload['createdBy'] = existingData['createdBy'] || user.uid;
      payload['createdByEmail'] = existingData['createdByEmail'] || user.email || '';

      // Only admins may change the explicit full-access user list.
      if (!isAdmin || !Object.prototype.hasOwnProperty.call(payload, 'authorizedUserIds')) {
        if (Array.isArray(existingData['authorizedUserIds'])) payload['authorizedUserIds'] = existingData['authorizedUserIds'];
        else delete payload['authorizedUserIds'];
      } else {
        const requestedIds = payload['authorizedUserIds'];
        if (!Array.isArray(requestedIds) || requestedIds.length > 100
          || requestedIds.some((id) => typeof id !== 'string' || !id.trim())
          || new Set(requestedIds).size !== requestedIds.length) {
          throw new Error('Invalid auction access assignment.');
        }
        const assignedProfiles = await Promise.all(requestedIds.map((uid) => firestore.doc(`users/${uid}`).get()));
        if (assignedProfiles.some((assigned) => !assigned.exists
          || assigned.data()?.['active'] !== true
          || assigned.data()?.['role'] !== 'user')) {
          throw new Error('Only active standard users can be assigned to an auction.');
        }
        payload['authorizedUserIds'] = requestedIds;
      }
    }
    if (body.collection === 'users' && body.id && user && body.id === user.uid && ['set', 'update'].includes(body.action)) {
      const existing = await records.doc(body.id).get();
      if (existing.exists) {
        const existingData = existing.data() || {};
        for (const field of ['role', 'active', 'teamLimit', 'playerLimit', 'email']) {
          if (Object.prototype.hasOwnProperty.call(existingData, field)) {
            payload[field] = existingData[field];
          } else {
            delete payload[field];
          }
        }
      } else {
        // Public signup must never grant administrative privileges.
        payload['role'] = 'user';
        payload['active'] = true;
      }
      payload['uid'] = user.uid;
    }

    switch (body.action) {
      case 'getAll': {
        const profile = user && body.collection === 'auctions'
          ? await firestore.doc(`users/${user.uid}`).get()
          : null;
        const isAdmin = profile?.data()?.['role'] === 'admin';
        const snapshots = user && body.collection === 'auctions' && !isAdmin
          ? await Promise.all([
            records.where('createdBy', '==', user.uid).get(),
            ...(user.email_verified === true && user.email
              ? [records.where('createdByEmail', '==', user.email).get()]
              : []),
            records.where('authorizedUserIds', 'array-contains', user.uid).get()
          ])
          : [await records.get()];
        const entries = new Map(snapshots.flatMap((snapshot) => snapshot.docs)
          .map((entry) => [entry.id, { id: entry.id, ...entry.data() }]));
        const responseEntries = [...entries.values()];
        const response = user ? responseEntries : responseEntries.map((entry) => publicResponse(body.collection, entry));
        if (!user) cachePublicDataResult(req, body, response);
        res.json(response);
        return;
      }
      case 'getById': {
        if (!body.id) throw new Error('Document id is required.');
        const entry = await records.doc(body.id).get();
        const result = entry.exists ? { id: entry.id, ...entry.data() } : null;
        const response = result && !user ? publicResponse(body.collection, result) : result;
        if (!user) cachePublicDataResult(req, body, response);
        res.json(response);
        return;
      }
      case 'getOneByField': {
        if (!body.field) throw new Error('Field is required.');
        const snapshot = await records.where(body.field, '==', body.value).limit(1).get();
        const entry = snapshot.docs[0];
        const result = entry ? { id: entry.id, ...entry.data() } : null;
        const response = result && !user ? publicResponse(body.collection, result) : result;
        if (!user) cachePublicDataResult(req, body, response);
        res.json(response);
        return;
      }
      case 'add': {
        const entry = await records.add(payload);
        clearPublicDataCache(auctionIdFromCollection(body.collection) || (body.collection === 'auctions' ? body.id : undefined));
        res.status(201).json({ id: entry.id });
        return;
      }
      case 'set':
      case 'update': {
        if (!body.id) throw new Error('Document id is required.');
        const entry = records.doc(body.id);
        if (body.action === 'set'
          && body.collection === 'users'
          && user
          && body.id === user.uid) {
          const existing = await entry.get();
          if (!existing.exists) {
            // Atomically create the first profile without a transaction callback.
            // This avoids transaction callback contract issues and prevents overwriting
            // a profile if two first-login requests arrive at the same time.
            try {
              await entry.create(payload);
            } catch (error) {
              const code = (error as { code?: number | string })?.code;
              if (code !== 6 && code !== '6' && code !== 'already-exists') throw error;
              const racedProfile = await entry.get();
              if (!racedProfile.exists) throw error;
            }
          } else {
            await entry.set(payload);
          }
        } else if (body.action === 'set') {
          await entry.set(payload);
        } else {
          await entry.update(payload);
        }
        clearPublicDataCache(auctionIdFromCollection(body.collection) || (body.collection === 'auctions' ? body.id : undefined));
        res.status(204).end();
        return;
      }
      case 'delete': {
        if (!body.id) throw new Error('Document id is required.');
        await records.doc(body.id).delete();
        clearPublicDataCache(auctionIdFromCollection(body.collection) || (body.collection === 'auctions' ? body.id : undefined));
        res.status(204).end();
        return;
      }
      case 'createIfNoMatchingField': {
        if (!body.id || !body.field) throw new Error('Document id and field are required.');
        const created = await firestore.runTransaction((transaction) =>
          transaction.get(records.where(body.field!, '==', body.value).limit(1)).then((duplicate) => {
            if (!duplicate.empty) return false;
            const entry = records.doc(body.id!);
            return transaction.get(entry).then((existing) => {
              if (existing.exists) return false;
              transaction.set(entry, payload);
              return true;
            });
          })
        );
        clearPublicDataCache(auctionIdFromCollection(body.collection) || undefined);
        res.status(created ? 201 : 409).json({ created });
        return;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to process data request.';
    const status = /Authentication|access/.test(message) ? 403 : 400;
    res.status(status).json({ error: message });
  }
};

/** Allows an active admin to set a password for an existing Firebase Auth user. */
app.post('/api/admin/users/:uid/password', async (req, res) => {
  const { uid } = req.params;
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  try {
    const header = req.header('authorization') || '';
    if (!header.startsWith('Bearer ')) throw new Error('Authentication is required.');

    const auth = getAdminAuth(adminApp);
    const adminToken = await auth.verifyIdToken(header.slice(7), true);
    const adminProfile = await firestore.doc(`users/${adminToken.uid}`).get();
    if (!adminProfile.exists
      || adminProfile.data()?.['active'] !== true
      || adminProfile.data()?.['role'] !== 'admin') {
      res.status(403).json({ error: 'Only active administrators can change user passwords.' });
      return;
    }

    if (!uid || uid === adminToken.uid) {
      res.status(400).json({ error: 'Select a valid user account.' });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
      return;
    }

    const targetProfile = await firestore.doc(`users/${uid}`).get();
    if (!targetProfile.exists) {
      res.status(404).json({ error: 'User profile not found.' });
      return;
    }

    await auth.updateUser(uid, { password });
    await auth.revokeRefreshTokens(uid);
    res.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to change user password.';
    const status = /Authentication|administrator|access/i.test(message) ? 403 : /not found/i.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

app.post('/api/data/{*path}', handleFirestoreRequest);
// Kept temporarily for browsers that still have the prior frontend bundle cached.
app.post('/api/firestore', handleFirestoreRequest);

/** Lists only public auction tiles, without exposing private auction settings or ownership. */
app.post('/api/public/auctions', publicRateLimit('public-auctions', 60, 60_000), async (_req, res) => {
  try {
    const cached = publicAuctionsCache.get(publicAuctionsCacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.set('Cache-Control', 'public, max-age=30');
      res.json(cached.value);
      return;
    }
    const collection = firestore.collection('auctions');
    const allAuctions = await collection.get();
    const liveStates = await Promise.all(
      allAuctions.docs.map((document) => firestore.doc(`auctions/${document.id}/liveState/current`).get())
    );
    const auctions = allAuctions.docs.map((document, index) => {
        const data = document.data();
        const liveState = liveStates[index].data();
        return {
          id: document.id,
          auctionName: typeof data['auctionName'] === 'string' ? data['auctionName'] : '',
          auctionDate: typeof data['auctionDate'] === 'string' ? data['auctionDate'] : '',
          logo: typeof data['logo'] === 'string' ? data['logo'] : '',
          organizerName: typeof data['organizerName'] === 'string' ? data['organizerName'] : '',
          organizerContact: typeof data['organizerContact'] === 'string' ? data['organizerContact'] : '',
          isActive: data['isActive'] === true,
          completed: liveState?.['status'] === 'completed',
          publicLiveViewEnabled: data['publicLiveViewEnabled'] === true,
          registrationLinkEnabled: data['registrationLinkEnabled'] === true
        };
      });
    publicAuctionsCache.set(publicAuctionsCacheKey, {
      expiresAt: Date.now() + publicAuctionsCacheTtlMs,
      value: auctions
    });
    res.set('Cache-Control', 'public, max-age=30');
    res.json(auctions);
  } catch (error) {
    console.error('Unable to list public auctions:', error);
    res.status(500).json({ error: 'Unable to load public auctions.' });
  }
});

/** Permanently deletes an auction and its owned data; restricted to active admins. */
app.post('/api/auctions/:auctionId/delete', async (req, res) => {
  const { auctionId } = req.params;

  try {
    await requireAuctionAdmin(req, auctionId);

    // Capture asset URLs while auction records still exist. Do not delete Storage files yet:
    // a Firestore failure must not leave the auction partially stripped of its images.
    const auctionAssetUrls = await collectAuctionAssetUrls(auctionId);

    // recursiveDelete removes every nested collection/document, including future subcollections.
    await firestore.recursiveDelete(firestore.doc(`auctions/${auctionId}`));

    // Remove records created by the older flat-collection data model.
    await Promise.all([
      ...['teams', 'players', 'bids', 'playerCategories'].map((name) =>
        deleteCollectionInBatches(name, auctionId)
      ),
      firestore.doc(`auctionSettings/${auctionId}`).delete()
    ]);

    // Clear only selection documents that point to this auction; keep user profiles intact.
    // Legacy global selections are stored in auctionSettings. Per-user preferences
    // live at users/{uid}/preferences/current; they are intentionally not queried
    // with collectionGroup here because that requires an extra Firestore index.
    // The client clears its own stale preference automatically when the auction is missing.
    const legacySelections = await firestore.collection('auctionSettings')
      .where('activeAuctionId', '==', auctionId)
      .get();
    const selections = legacySelections.docs;
    for (let offset = 0; offset < selections.length; offset += 400) {
      const batch = firestore.batch();
      selections.slice(offset, offset + 400).forEach((document) => batch.delete(document.ref));
      await batch.commit();
    }

    clearPublicDataCache(auctionId);
    publicAuctionsCache.delete(publicAuctionsCacheKey);

    // Firestore deletion is complete. Storage cleanup is best-effort so a Storage
    // outage cannot make the UI report that the already-deleted auction still exists.
    try {
      await deleteAuctionStorageAssets(auctionId, auctionAssetUrls);
    } catch (storageError) {
      console.error(`Auction ${auctionId} was deleted from Firestore, but some Storage assets could not be removed:`, storageError);
    }

    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to delete auction.';
    const status = /Authentication|access|administrator|inactive/i.test(message)
      ? 403
      : /not found/i.test(message) ? 404 : 400;
    res.status(status).json({ error: message });
  }
});

/** Supplies only the duplicate/limit checks needed by the anonymous registration form. */
app.post('/api/public/auctions/:auctionId/registration-check', publicRateLimit('registration-check', 30, 15 * 60_000), async (req, res) => {
  const { auctionId } = req.params;
  const mobile = typeof req.body?.mobile === 'string' ? req.body.mobile.trim() : '';
  try {
    const auction = await firestore.doc(`auctions/${auctionId}`).get();
    if (!auction.exists || auction.data()?.['registrationLinkEnabled'] !== true) {
      res.status(404).json({ error: 'Registration is unavailable.' });
      return;
    }
    const players = firestore.collection(`auctions/${auctionId}/players`);
    const [matchingMobile, allPlayers] = await Promise.all([
      mobile ? players.where('mobile', '==', mobile).limit(1).get() : Promise.resolve(null),
      players.count().get()
    ]);
    const playerLimit = Number(auction.data()?.['playerLimit'] ?? 10);
    res.json({
      mobileRegistered: matchingMobile ? !matchingMobile.empty : false,
      canRegister: allPlayers.data().count < playerLimit
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to check registration.' });
  }
});

/** Creates a public registration from a fixed schema; the browser cannot set sale or payment state. */
app.post(
  '/api/public/auctions/:auctionId/registrations',
  publicRateLimit('public-registration', 20, 15 * 60_000, 'Too many registration attempts. Please try again later.'),
  async (req, res) => {
  const { auctionId } = req.params;
  const input = req.body as Record<string, unknown>;
  const text = (name: string, max: number, required = false) => {
    const value = typeof input[name] === 'string' ? input[name].trim() : '';
    if ((required && !value) || value.length > max) throw new Error(`Invalid ${name}.`);
    return value;
  };

  try {
    const auctionRef = firestore.doc(`auctions/${auctionId}`);
    const auctionSnapshot = await auctionRef.get();
    const auction = auctionSnapshot.data();
    if (!auctionSnapshot.exists || auction?.['registrationLinkEnabled'] !== true) throw new Error('Registration is unavailable.');

    const firstName = text('firstName', 80, true);
    const lastName = text('lastName', 80);
    const mobile = text('mobile', 10, true);
    const jerseyNumber = text('jerseyNumber', 3);
    const playerType = text('playerType', 50);
    const currentTeam = text('currentTeam', 100);
    const categoryId = text('categoryId', 128);
    const tshirtSize = text('tshirtSize', 30);
    const trouserSize = text('trouserSize', 30);
    const note = text('note', 500);
    const photo = text('photo', 2000, true);
    if (!/^\d{10}$/.test(mobile) || (jerseyNumber && !/^\d{1,3}$/.test(jerseyNumber)) || !isPlayerPhotoUrl(photo)) {
      throw new Error('Registration details are invalid.');
    }

    let category: Record<string, unknown> | undefined;
    if (categoryId) {
      const categorySnapshot = await firestore.doc(`auctions/${auctionId}/categories/${categoryId}`).get();
      if (!categorySnapshot.exists) throw new Error('Selected category is unavailable.');
      category = categorySnapshot.data();
    }

    const paymentRequired = auction['registrationPaymentEnabled'] === true;
    const paymentId = paymentRequired ? text('paymentId', 128, true) : '';
    const paymentOrderId = paymentRequired ? text('paymentOrderId', 128, true) : '';
    const expectedAmount = Math.round(Number(auction['registrationPaymentAmount'] || 0) * 100);
    if (paymentRequired) {
      if (!razorpay || expectedAmount < 100) throw new Error('Registration payment is not configured.');
      const [payment, order] = await Promise.all([
        razorpay.payments.fetch(paymentId),
        razorpay.orders.fetch(paymentOrderId)
      ]);
      if (payment.order_id !== paymentOrderId || payment.status !== 'captured'
        || order.notes?.['auctionId'] !== auctionId || order.amount !== expectedAmount || payment.amount !== expectedAmount) {
        throw new Error('Registration payment could not be verified.');
      }
    }

    const players = firestore.collection(`auctions/${auctionId}/players`);
    const created = await firestore.runTransaction((transaction) => {
      // Return this chain explicitly. The Admin SDK requires the transaction
      // callback itself to return a Promise on every execution attempt.
      return Promise.all([
        transaction.get(players.where('mobile', '==', mobile).limit(1)),
        transaction.get(players.limit(Math.max(1, Number(auction['playerLimit'] ?? 10)))),
        paymentRequired ? transaction.get(players.where('paymentId', '==', paymentId).limit(1)) : Promise.resolve(null)
      ]).then(([sameMobile, existingPlayers, samePayment]) => {
        if (!sameMobile.empty) throw new Error('Player with this mobile number already exists.');
        if (paymentRequired && samePayment && !samePayment.empty) throw new Error('This payment has already been used.');
        if (existingPlayers.size >= Math.max(0, Number(auction['playerLimit'] ?? 10))) throw new Error('Player limit reached.');

        // Never use a phone number as a Firestore document ID; IDs are public references.
        const playerRef = players.doc();
        transaction.set(playerRef, {
          auctionId, firstName, lastName, mobile, jerseyNumber, playerType, currentTeam,
          categoryId, categoryName: String(category?.['name'] || ''), tshirtSize, trouserSize, note, photo,
          baseBid: Number(category?.['basePrice'] ?? auction['basePlayerPrice'] ?? 0),
          bidIncreaseBy: Number(category?.['bidIncreaseBy'] ?? auction['bidIncreaseBy'] ?? 0),
          paymentRequired, paymentOrderId, paymentId, paymentAmount: paymentRequired ? expectedAmount / 100 : 0,
          paymentPaidAt: paymentRequired ? new Date().toISOString() : '',
          paymentStatus: paymentRequired ? 'Verified' : 'Not required', status: 'Available'
        });
        return playerRef.id;
      });
    });
    clearPublicDataCache(auctionId);
    res.status(201).json({ id: created });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to submit registration.' });
  }
});

/** Atomically marks an available player as Unsold. */
app.post('/api/auctions/:auctionId/players/:playerId/mark-unsold', async (req, res) => {
  const { auctionId, playerId } = req.params;
  try {
    await requireAuctionManager(req, auctionId);
    const playerRef = firestore.doc(`auctions/${auctionId}/players/${playerId}`);
    const player = await firestore.runTransaction((transaction) =>
      transaction.get(playerRef).then((snapshot) => {
        if (!snapshot.exists) throw new Error('Player no longer exists.');
        const currentPlayer = snapshot.data()!;
        if (currentPlayer['status'] !== 'Available') {
          throw new Error('This player is no longer available.');
        }
        transaction.update(playerRef, {
          status: 'Unsold',
          soldToTeamId: '',
          soldPrice: 0
        });
        return { ...currentPlayer, id: playerId, status: 'Unsold', soldToTeamId: '', soldPrice: 0 };
      })
    );
    clearPublicDataCache(auctionId);
    res.json(player);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to mark player unsold.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

/** Atomically returns a player from Unsold to Available. */
app.post('/api/auctions/:auctionId/players/:playerId/mark-available', async (req, res) => {
  const { auctionId, playerId } = req.params;
  try {
    await requireAuctionManager(req, auctionId);
    const playerRef = firestore.doc(`auctions/${auctionId}/players/${playerId}`);
    const player = await firestore.runTransaction((transaction) =>
      transaction.get(playerRef).then((snapshot) => {
        if (!snapshot.exists) throw new Error('Player no longer exists.');
        const currentPlayer = snapshot.data()!;
        if (currentPlayer['status'] !== 'Unsold') {
          throw new Error('This player is no longer unsold.');
        }
        const updatedPlayer = {
          ...currentPlayer,
          status: 'Available',
          soldToTeamId: '',
          soldPrice: 0
        };
        transaction.update(playerRef, {
          status: updatedPlayer.status,
          soldToTeamId: updatedPlayer.soldToTeamId,
          soldPrice: updatedPlayer.soldPrice
        });
        return { ...updatedPlayer, id: playerId };
      })
    );
    clearPublicDataCache(auctionId);
    res.json(player);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to return the player to the auction.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

/** Atomically records a sale, deducts points, increments the team count, and marks the player sold. */
app.post('/api/auctions/:auctionId/sales', async (req, res) => {
  const { auctionId } = req.params;
  const playerId = typeof req.body?.playerId === 'string' ? req.body.playerId : '';
  const teamId = typeof req.body?.teamId === 'string' ? req.body.teamId : '';
  const bidAmount = Number(req.body?.bidAmount);
  try {
    await requireAuctionManager(req, auctionId);
    if (!playerId || !teamId || !Number.isFinite(bidAmount) || bidAmount <= 0) throw new Error('Valid player, team, and bid are required.');

    const result = await firestore.runTransaction((transaction) => {
      const playerRef = firestore.doc(`auctions/${auctionId}/players/${playerId}`);
      const teamRef = firestore.doc(`auctions/${auctionId}/teams/${teamId}`);
      const auctionRef = firestore.doc(`auctions/${auctionId}`);
      const liveStateRef = firestore.doc(`auctions/${auctionId}/liveState/current`);
      return Promise.all([
        transaction.get(playerRef),
        transaction.get(teamRef),
        transaction.get(auctionRef),
        transaction.get(liveStateRef)
      ]).then(async ([playerSnapshot, teamSnapshot, auctionSnapshot, liveStateSnapshot]) => {
        if (!playerSnapshot.exists || !teamSnapshot.exists || !auctionSnapshot.exists) {
          throw new Error('Player, team, or auction no longer exists.');
        }
        if (!liveStateSnapshot.exists) throw new Error('The live auction state is unavailable. Reload the current player and try again.');

        const player = playerSnapshot.data()!;
        const team = teamSnapshot.data()!;
        const auction = auctionSnapshot.data()!;
        const liveState = liveStateSnapshot.data()!;

        if (player['status'] !== 'Available') throw new Error('This player is no longer available.');
        if (liveState['currentPlayerId'] !== playerId) throw new Error('The selected player has changed. Refresh the auction before selling.');
        if (liveState['highestTeamId'] !== teamId) throw new Error('The highest-bidding team has changed. Refresh the auction before selling.');
        const categoryId = typeof player['categoryId'] === 'string' ? player['categoryId'] : '';
        let maximumBid = Number(auction['maximumBid'] || 0);
        if (categoryId) {
          const categorySnapshot = await transaction.get(firestore.doc(`auctions/${auctionId}/categories/${categoryId}`));
          if (categorySnapshot.exists) {
            maximumBid = Number(categorySnapshot.data()?.['maximumBid'] || 0);
          }
        }
        if (maximumBid > 0 && bidAmount > maximumBid) {
          throw new Error(`The maximum bid for this player is ${maximumBid}.`);
        }
        if (!Number.isFinite(Number(liveState['currentBid']))
          || Number(liveState['currentBid']) !== bidAmount) {
          throw new Error('The current bid has changed. Refresh the auction before selling.');
        }

        const remainingPoints = Number(team['remainingPoints'] || 0);
        const playersBought = Number(team['playersBought'] || 0);
        const playerLimit = Math.min(
          Number(team['playerLimit'] || Infinity),
          Number(auction['playersPerTeam'] || Infinity)
        );
        if (remainingPoints < bidAmount) throw new Error('This team does not have enough points.');
        if (playersBought >= playerLimit) throw new Error('This team has reached its player limit.');

        const bidRef = firestore.collection(`auctions/${auctionId}/bids`).doc();
        const soldDate = new Date().toISOString();
        transaction.set(bidRef, {
          auctionId, playerId, playerName: `${player['firstName'] || ''} ${player['lastName'] || ''}`.trim(),
          teamId, teamName: team['teamName'] || '', bidAmount,
          mobile: player['mobile'] || '', jerseyNumber: player['jerseyNumber'] || '',
          tshirtSize: player['tshirtSize'] || '', trouserSize: player['trouserSize'] || '',
          photoUrl: player['photo'] || '', sold: true, soldDate
        });
        transaction.update(playerRef, { status: 'Sold', soldToTeamId: teamId, soldPrice: bidAmount });
        transaction.update(teamRef, {
          remainingPoints: remainingPoints - bidAmount,
          playersBought: playersBought + 1
        });
        return {
          bidId: bidRef.id,
          player: { id: playerId, ...player, status: 'Sold', soldToTeamId: teamId, soldPrice: bidAmount },
          team: { id: teamId, ...team, remainingPoints: remainingPoints - bidAmount, playersBought: playersBought + 1 }
        };
      });
    });
    clearPublicDataCache(auctionId);
    res.status(201).json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to record sale.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/bids/:bidId/undo', async (req, res) => {
  const { auctionId, bidId } = req.params;
  try {
    await requireAuctionManager(req, auctionId);
    await firestore.runTransaction((transaction) => {
      const bidRef = firestore.doc(`auctions/${auctionId}/bids/${bidId}`);
      return transaction.get(bidRef).then((bidSnapshot) => {
        if (!bidSnapshot.exists) throw new Error('The sale no longer exists.');
        const bid = bidSnapshot.data()!;
        if (bid['sold'] !== true) throw new Error('Only sold bid records can be undone.');
        const playerRef = firestore.doc(`auctions/${auctionId}/players/${String(bid['playerId'] || '')}`);
        const teamRef = firestore.doc(`auctions/${auctionId}/teams/${String(bid['teamId'] || '')}`);
        return Promise.all([transaction.get(playerRef), transaction.get(teamRef)]).then(([playerSnapshot, teamSnapshot]) => {
          transaction.delete(bidRef);
          if (playerSnapshot.exists) {
            transaction.update(playerSnapshot.ref, { status: 'Available', soldToTeamId: '', soldPrice: 0 });
          }
          if (teamSnapshot.exists) {
            const team = teamSnapshot.data()!;
            transaction.update(teamSnapshot.ref, {
              remainingPoints: Number(team['remainingPoints'] || 0) + Number(bid['bidAmount'] || 0),
              playersBought: Math.max(0, Number(team['playersBought'] || 0) - 1)
            });
          }
        });
      });
    });
    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to undo sale.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/bids/:bidId/status', async (req, res) => {
  const { auctionId, bidId } = req.params;
  const status = req.body?.status;
  if (status !== 'Available' && status !== 'Unsold') {
    res.status(400).json({ error: 'A valid player status is required.' });
    return;
  }
  try {
    await requireAuctionManager(req, auctionId);
    await firestore.runTransaction((transaction) => {
      const bidRef = firestore.doc(`auctions/${auctionId}/bids/${bidId}`);
      return transaction.get(bidRef).then((bidSnapshot) => {
        if (!bidSnapshot.exists) throw new Error('The sale no longer exists.');
        const bid = bidSnapshot.data()!;
        const playerRef = firestore.doc(`auctions/${auctionId}/players/${String(bid['playerId'] || '')}`);
        const teamRef = firestore.doc(`auctions/${auctionId}/teams/${String(bid['teamId'] || '')}`);
        return Promise.all([transaction.get(playerRef), transaction.get(teamRef)]).then(([playerSnapshot, teamSnapshot]) => {
          transaction.delete(bidRef);
          if (playerSnapshot.exists) {
            transaction.update(playerSnapshot.ref, {
              status,
              soldToTeamId: status === 'Available' ? '' : bid['teamId'] || '',
              soldPrice: status === 'Available' ? 0 : Number(bid['bidAmount'] || 0)
            });
          }
          if (teamSnapshot.exists) {
            const team = teamSnapshot.data()!;
            transaction.update(teamSnapshot.ref, {
              remainingPoints: Number(team['remainingPoints'] || 0) + Number(bid['bidAmount'] || 0),
              playersBought: Math.max(0, Number(team['playersBought'] || 0) - 1)
            });
          }
        });
      });
    });
    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to change player status.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/categories/:categoryId/apply', async (req, res) => {
  const { auctionId, categoryId } = req.params;
  const categoryName = typeof req.body?.categoryName === 'string' ? req.body.categoryName.trim() : '';
  const basePrice = Number(req.body?.basePrice);
  const maximumBid = Number(req.body?.maximumBid);
  const bidIncreaseBy = Number(req.body?.bidIncreaseBy);
  if (!categoryName || !Number.isFinite(basePrice) || basePrice < 1
    || !Number.isFinite(maximumBid) || maximumBid < 0
    || (maximumBid > 0 && maximumBid < basePrice)
    || !Number.isFinite(bidIncreaseBy) || bidIncreaseBy < 1) {
    res.status(400).json({ error: 'Valid category details are required.' });
    return;
  }
  try {
    await requireAuctionManager(req, auctionId);
    const categoryRef = firestore.doc(`auctions/${auctionId}/categories/${categoryId}`);
    const playersQuery = firestore.collection(`auctions/${auctionId}/players`)
      .where('categoryId', '==', categoryId);
    const categoryUpdate = {
      auctionId,
      name: categoryName,
      basePrice,
      maximumBid,
      bidIncreaseBy,
      updatedAt: new Date().toISOString()
    };
    const playerUpdate = { categoryName, baseBid: basePrice, bidIncreaseBy };

    try {
      await firestore.runTransaction((transaction) =>
        Promise.all([
          transaction.get(categoryRef),
          transaction.get(playersQuery)
        ]).then(([categorySnapshot, players]) => {
          if (!categorySnapshot.exists) throw new Error('Category no longer exists.');
          if (players.size + 1 > maxCategoryTransactionWrites) {
            throw new CategoryTransactionWriteLimitError();
          }
          transaction.update(categorySnapshot.ref, categoryUpdate);
          for (const player of players.docs) {
            transaction.update(player.ref, playerUpdate);
          }
        })
      );
    } catch (error) {
      if (!(error instanceof CategoryTransactionWriteLimitError)) throw error;

      const [categorySnapshot, players] = await Promise.all([
        categoryRef.get(),
        playersQuery.get()
      ]);
      if (!categorySnapshot.exists) throw new Error('Category no longer exists.');
      try {
        await updatePlayersWithBulkWriter(players.docs, playerUpdate);
        await categoryRef.update(categoryUpdate);
      } catch (error) {
        clearPublicDataCache(auctionId);
        throw error;
      }
    }

    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to update category.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/categories/:categoryId/delete', async (req, res) => {
  const { auctionId, categoryId } = req.params;
  try {
    await requireAuctionManager(req, auctionId);
    const auctionRef = firestore.doc(`auctions/${auctionId}`);
    const categoryRef = firestore.doc(`auctions/${auctionId}/categories/${categoryId}`);
    const playersQuery = firestore.collection(`auctions/${auctionId}/players`)
      .where('categoryId', '==', categoryId);

    try {
      await firestore.runTransaction((transaction) =>
        Promise.all([
          transaction.get(auctionRef),
          transaction.get(categoryRef),
          transaction.get(playersQuery)
        ]).then(([auctionSnapshot, categorySnapshot, players]) => {
          if (!categorySnapshot.exists) throw new Error('Category no longer exists.');
          if (players.size + 1 > maxCategoryTransactionWrites) {
            throw new CategoryTransactionWriteLimitError();
          }
          const auction = auctionSnapshot.data() || {};
          const regularBasePrice = Number(auction['basePlayerPrice'] ?? 0);
          const regularBidIncrease = Number(auction['bidIncreaseBy'] ?? 0);
          transaction.delete(categorySnapshot.ref);
          for (const player of players.docs) {
            transaction.update(player.ref, {
              categoryId: '',
              categoryName: '',
              baseBid: regularBasePrice,
              bidIncreaseBy: regularBidIncrease
            });
          }
        })
      );
    } catch (error) {
      if (!(error instanceof CategoryTransactionWriteLimitError)) throw error;

      const [auctionSnapshot, categorySnapshot, players] = await Promise.all([
        auctionRef.get(),
        categoryRef.get(),
        playersQuery.get()
      ]);
      if (!categorySnapshot.exists) throw new Error('Category no longer exists.');
      const auction = auctionSnapshot.data() || {};
      try {
        await updatePlayersWithBulkWriter(players.docs, {
          categoryId: '',
          categoryName: '',
          baseBid: Number(auction['basePlayerPrice'] ?? 0),
          bidIncreaseBy: Number(auction['bidIncreaseBy'] ?? 0)
        });
        await categoryRef.delete();
      } catch (error) {
        clearPublicDataCache(auctionId);
        throw error;
      }
    }

    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to delete category.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/teams/reconcile', async (req, res) => {
  const { auctionId } = req.params;
  const pointsPerTeam = Number(req.body?.pointsPerTeam);
  const playersPerTeam = Number(req.body?.playersPerTeam);
  if (!Number.isFinite(pointsPerTeam) || pointsPerTeam < 0
    || !Number.isFinite(playersPerTeam) || playersPerTeam < 0) {
    res.status(400).json({ error: 'Valid team limits are required.' });
    return;
  }
  try {
    await requireAuctionManager(req, auctionId);
    await firestore.runTransaction((transaction) =>
      Promise.all([
        transaction.get(firestore.collection(`auctions/${auctionId}/teams`)),
        transaction.get(firestore.collection(`auctions/${auctionId}/bids`).where('sold', '==', true))
      ]).then(([teams, bids]) => {
        for (const team of teams.docs) {
          const teamBids = bids.docs.filter((bid) => bid.data()['teamId'] === team.id);
          const spent = teamBids.reduce((total, bid) => total + Number(bid.data()['bidAmount'] || 0), 0);
          transaction.update(team.ref, {
            totalPoints: pointsPerTeam,
            remainingPoints: pointsPerTeam - spent,
            playerLimit: playersPerTeam,
            playersBought: teamBids.length
          });
        }
      })
    );
    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to reconcile teams.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/bids/sync-player', async (req, res) => {
  const { auctionId } = req.params;
  const playerId = typeof req.body?.playerId === 'string' ? req.body.playerId : '';
  if (!playerId) {
    res.status(400).json({ error: 'Player id is required.' });
    return;
  }
  try {
    await requireAuctionManager(req, auctionId);
    await firestore.runTransaction((transaction) =>
      transaction.get(
        firestore.collection(`auctions/${auctionId}/bids`).where('playerId', '==', playerId)
      ).then((bids) => {
        for (const bid of bids.docs) {
          transaction.update(bid.ref, {
            playerName: typeof req.body?.playerName === 'string' ? req.body.playerName : bid.data()['playerName'] || '',
            mobile: typeof req.body?.mobile === 'string' ? req.body.mobile : bid.data()['mobile'] || '',
            jerseyNumber: typeof req.body?.jerseyNumber === 'string' ? req.body.jerseyNumber : bid.data()['jerseyNumber'] || '',
            tshirtSize: typeof req.body?.tshirtSize === 'string' ? req.body.tshirtSize : bid.data()['tshirtSize'] || '',
            photoUrl: typeof req.body?.photoUrl === 'string' ? req.body.photoUrl : bid.data()['photoUrl'] || ''
          });
        }
      })
    );
    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to sync player bids.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/auctions/:auctionId/bids/sync-team', async (req, res) => {
  const { auctionId } = req.params;
  const teamId = typeof req.body?.teamId === 'string' ? req.body.teamId : '';
  const teamName = typeof req.body?.teamName === 'string' ? req.body.teamName : '';
  if (!teamId) {
    res.status(400).json({ error: 'Team id is required.' });
    return;
  }
  try {
    await requireAuctionManager(req, auctionId);
    await firestore.runTransaction((transaction) =>
      transaction.get(
        firestore.collection(`auctions/${auctionId}/bids`).where('teamId', '==', teamId)
      ).then((bids) => {
        for (const bid of bids.docs) transaction.update(bid.ref, { teamName });
      })
    );
    clearPublicDataCache(auctionId);
    res.status(204).end();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to sync team bids.';
    res.status(/Authentication|access/.test(message) ? 403 : 400).json({ error: message });
  }
});

app.post('/api/create-order', publicRateLimit('create-order', 10, 15 * 60_000), async (req, res) => {
  if (!razorpay || !razorpayKeyId) {
    res.status(500).json({ error: 'Payment service is not configured.' });
    return;
  }

  const auctionId = typeof req.body?.auctionId === 'string' ? req.body.auctionId.trim() : '';

  if (!auctionId) {
    res.status(400).json({ error: 'A valid auction is required.' });
    return;
  }

  try {
    const auction = await firestore.doc(`auctions/${auctionId}`).get();
    const settings = auction.data();
    const amount = Math.round(Number(settings?.['registrationPaymentAmount'] || 0) * 100);
    if (!auction.exists || settings?.['registrationLinkEnabled'] !== true
      || settings?.['registrationPaymentEnabled'] !== true || amount < 100) {
      res.status(400).json({ error: 'Registration payment is unavailable.' });
      return;
    }
    const order = await razorpay.orders.create({
      amount,
      currency: 'INR',
      receipt: `auction_${auctionId.slice(0, 24)}_${Date.now()}`.slice(0, 40),
      notes: { auctionId }
    });

    res.status(201).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      key_id: razorpayKeyId
    });
  } catch (error: unknown) {
    const statusCode = (error as { statusCode?: number })?.statusCode;
    console.error('Razorpay order creation failed:', error);
    res.status(statusCode === 401 ? 401 : 500).json({
      error: statusCode === 401 ? 'Payment service authentication failed.' : 'Unable to create payment order.'
    });
  }
});

app.post('/api/verify-payment', publicRateLimit('verify-payment', 10, 15 * 60_000), async (req, res) => {
  if (!razorpayKeySecret || !razorpay) {
    res.status(500).json({ error: 'Payment service is not configured.' });
    return;
  }

  const orderId = typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id : '';
  const paymentId = typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id : '';
  const signature = typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature : '';
  const auctionId = typeof req.body?.auctionId === 'string' ? req.body.auctionId.trim() : '';

  if (!orderId || !paymentId || !signature || !auctionId) {
    res.status(400).json({ error: 'Payment verification details are missing.' });
    return;
  }

  const expectedSignature = createHmac('sha256', razorpayKeySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const signatureMatches = signature.length === expectedSignature.length && timingSafeEqual(
    Buffer.from(signature, 'utf8'),
    Buffer.from(expectedSignature, 'utf8')
  );

  if (!signatureMatches) {
    res.status(400).json({ error: 'Payment signature verification failed.' });
    return;
  }

  try {
    const [order, auction] = await Promise.all([
      razorpay.orders.fetch(orderId),
      firestore.doc(`auctions/${auctionId}`).get()
    ]);
    const expectedAmount = Math.round(Number(auction.data()?.['registrationPaymentAmount'] || 0) * 100);
    if (!auction.exists || auction.data()?.['registrationPaymentEnabled'] !== true
      || order.notes?.['auctionId'] !== auctionId || order.amount !== expectedAmount) {
      res.status(400).json({ error: 'This payment does not belong to the selected auction.' });
      return;
    }

    const payment = await razorpay.payments.fetch(paymentId);
    if (payment.order_id !== orderId || payment.status !== 'captured' || payment.amount !== expectedAmount) {
      res.status(400).json({ error: 'This payment has not been captured successfully.' });
      return;
    }

    res.json({
      success: true,
      order_id: orderId,
      payment_id: paymentId,
      auction_id: auctionId,
      amount: payment.amount
    });
  } catch (error) {
    console.error('Unable to validate Razorpay order:', error);
    res.status(400).json({ error: 'Unable to validate this payment order.' });
  }
});

/** Retrieves the captured amount for older registrations that predate paymentAmount storage. */
app.post('/api/payment-details', publicRateLimit('payment-details', 10, 15 * 60_000), async (req, res) => {
  if (!razorpay) {
    res.status(500).json({ error: 'Payment service is not configured.' });
    return;
  }

  const paymentId = typeof req.body?.paymentId === 'string' ? req.body.paymentId : '';
  const auctionId = typeof req.body?.auctionId === 'string' ? req.body.auctionId.trim() : '';
  if (!paymentId || !auctionId) {
    res.status(400).json({ error: 'Payment and auction details are required.' });
    return;
  }

  try {
    const payment = await razorpay.payments.fetch(paymentId);
    if (!payment.order_id || payment.status !== 'captured') {
      res.status(400).json({ error: 'This payment was not captured successfully.' });
      return;
    }
    const order = await razorpay.orders.fetch(payment.order_id);
    if (order.notes?.['auctionId'] !== auctionId) {
      res.status(400).json({ error: 'This payment does not belong to the selected auction.' });
      return;
    }
    res.json({ success: true, amount: payment.amount });
  } catch (error) {
    console.error('Unable to retrieve Razorpay payment:', error);
    res.status(400).json({ error: 'Unable to retrieve this payment.' });
  }
});

/**
 * Example Express Rest API endpoints can be defined here.
 * Uncomment and define endpoints as necessary.
 *
 * Example:
 * ```ts
 * app.get('/api/{*splat}', (req, res) => {
 *   // Handle API request
 * });
 * ```
 */

/**
 * Serve static files from /browser
 */
app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

/**
 * Handle all other requests by rendering the Angular application.
 */
function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function upsertHeadTag(html: string, matcher: RegExp, tag: string): string {
  if (matcher.test(html)) return html.replace(matcher, tag);
  return html.replace('</head>', `  ${tag}\n</head>`);
}

function applyRequestSeo(html: string, req: express.Request): { html: string; indexable: boolean } {
  const requestUrl = new URL(req.originalUrl || req.url, 'https://www.cricbids.com');
  const path = requestUrl.pathname.replace(/\/$/, '') || '/';
  const auctionRegistration = path === '/player-registration'
    && !!requestUrl.searchParams.get('auctionId');

  const pageSeo: Record<string, { title: string; description: string }> = {
    '/': {
      title: 'Cricbids | Cricket Auction Software',
      description: 'Run professional cricket, football, and tennis auctions online. Register players, manage teams, and conduct live auctions with Cricbids.'
    },
    '/cricket-auction-software': {
      title: 'Cricket Player Auction Platform for Tournaments | Cricbids',
      description: 'Run your cricket player auction online with Cricbids. Manage player registration, teams, budgets, categories and live bidding in one platform.'
    },
    '/how-it-works': {
      title: 'How Cricbids Works | Run a Cricket Auction Online',
      description: 'Learn how to set up teams, register players, and run a smooth live cricket auction with Cricbids.'
    },
    '/coming-auctions': {
      title: 'Upcoming Cricket Auctions | Cricbids',
      description: 'Find upcoming cricket auctions and share player registration links with Cricbids.'
    },
    '/player-registration': {
      title: 'Online Cricket Player Registration for Tournaments | Cricbids',
      description: 'Register for cricket tournaments online with Cricbids. Submit your player details and profile photo through a simple registration process shared by your tournament organiser.'
    },
    '/watch': {
      title: 'Watch Live Cricket Auctions | Cricbids',
      description: 'Watch live cricket auctions, follow player bids, view teams, and see results on Cricbids.'
    }
  };

  const dynamicPublicRoute = /^\/(?:watch|live-screen|youtube-live|auction-overlay|player-list)\//.test(path);
  const seo = pageSeo[path] ?? (path.startsWith('/watch/')
    ? { title: 'Watch Live Cricket Auction | Cricbids', description: 'Watch live cricket auction bids, teams, players, and results on Cricbids.' }
    : path.startsWith('/live-screen/')
      ? { title: 'Live Cricket Auction Screen | Cricbids', description: 'Follow the live player, current bid, teams, and auction activity on Cricbids.' }
      : path.startsWith('/player-list/')
        ? { title: 'Available Cricket Players | Cricbids', description: 'Browse the available players for this Cricbids auction.' }
        : path.startsWith('/auction-overlay/') || path.startsWith('/youtube-live/')
          ? { title: 'Live Auction Telecast Overlay | Cricbids', description: 'Live player, bid, and team details for cricket auction telecasts.' }
          : { title: 'Cricbids | Cricket Auction Software', description: 'Run professional sports auctions online with Cricbids.' });

  const indexable = !!pageSeo[path] && !auctionRegistration && !dynamicPublicRoute;
  const canonicalPath = path.startsWith('/player-list/') ? '/player-list' : path;
  const canonicalUrl = `https://www.cricbids.com${canonicalPath}`;
  const title = escapeHtmlAttribute(seo.title);
  const description = escapeHtmlAttribute(seo.description);
  const robots = indexable ? 'index, follow' : 'noindex, nofollow';
  const canonical = escapeHtmlAttribute(canonicalUrl);

  html = upsertHeadTag(html, /<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bname=["']description["'])[^>]*>/i, `<meta name="description" content="${description}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bname=["']robots["'])[^>]*>/i, `<meta name="robots" content="${robots}">`);
  html = upsertHeadTag(html, /<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>/i, `<link rel="canonical" href="${canonical}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bproperty=["']og:title["'])[^>]*>/i, `<meta property="og:title" content="${title}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bproperty=["']og:description["'])[^>]*>/i, `<meta property="og:description" content="${description}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bproperty=["']og:url["'])[^>]*>/i, `<meta property="og:url" content="${canonical}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bname=["']twitter:title["'])[^>]*>/i, `<meta name="twitter:title" content="${title}">`);
  html = upsertHeadTag(html, /<meta\b(?=[^>]*\bname=["']twitter:description["'])[^>]*>/i, `<meta name="twitter:description" content="${description}">`);

  return { html, indexable };
}

/**
 * Handle all other requests by rendering the Angular application.
 */
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then(async (response) => {
      if (!response) {
        next();
        return;
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html')) {
        await writeResponseToNodeResponse(response, res);
        return;
      }

      const { html, indexable } = applyRequestSeo(await response.text(), req);
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      headers.delete('etag');
      headers.set('content-type', contentType);
      headers.set('x-robots-tag', indexable ? 'index, follow' : 'noindex, nofollow');
      const seoResponse = new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
      await writeResponseToNodeResponse(seoResponse, res);
    })
    .catch(next);
});

/**
 * Start the server if this module is the main entry point, or it is ran via PM2.
 * The server listens on the port defined by the `PORT` environment variable, or defaults to 4000.
 */
if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, () => {
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

/**
 * Request handler used by the Angular CLI (for dev-server and during build) or Firebase Cloud Functions.
 */
export const reqHandler = createNodeRequestHandler(app);
