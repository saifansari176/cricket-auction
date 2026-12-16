import { inject, Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { Unsubscribe } from 'firebase/firestore';
import { AuctionSettings, PlayerFormFieldSettings } from '../models/auction-settings';
import { AuctionBid } from '../models/bid';
import { Player } from '../models/player';
import { Team } from '../models/team';
import { AuthService } from './auth.service';
import { FirebaseService } from './firestore.service';
import { PlayerStoreService } from './player-store.service';

export interface LiveAuctionState {
  currentPlayerId?: string;
  currentBid?: number;
  highestTeamId?: string;
  resultEvent?: LiveAuctionResultEvent;
  status?: 'live' | 'completed';
  lastAction?: LiveScreenAction;
  updatedAt?: string;
}

export interface PublicAuctionSummary {
  id: string;
  auctionName: string;
  auctionDate: string;
  logo: string;
  organizerName: string;
  organizerContact: string;
  isActive: boolean;
  completed: boolean;
  publicLiveViewEnabled: boolean;
  registrationLinkEnabled: boolean;
}

export interface LiveAuctionResultEvent {
  id: string;
  action: 'sold' | 'unsold';
  playerName: string;
  playerPhoto: string;
  teamName: string;
  bidAmount: number;
}

export type LiveScreenAction = 'bid' | 'load' | 'sold' | 'unsold' | 'undo';
export type AuctionScope = 'combined' | 'category';

@Injectable({
  providedIn: 'root'
})
export class AuctionService {

  firebase = inject(FirebaseService);

  authService = inject(AuthService);
  private playerStore = inject(PlayerStoreService);
  
  /** Each auction is now the parent document for its own teams, players and bids. */
  private auctionsCollection = 'auctions';
  private legacySettingsCollection = 'auctionSettings';
  private readonly selectionCollection = 'preferences';

  activeAuction$ = new BehaviorSubject<AuctionSettings | null>(null);
  selectedPlayer$ = new BehaviorSubject<{id: string, name: string} | null>(null);
  selectedCategoryId$ = new BehaviorSubject<string>('');
  auctionScope$ = new BehaviorSubject<AuctionScope>('combined');
  private returnToDashboardAfterSale = false;
  private readonly liveStateWriteQueues = new Map<string, Promise<void>>();
  private readonly liveStateUpdatedAt = new Map<string, string>();

  setReturnToDashboardAfterSale(value: boolean): void {
    this.returnToDashboardAfterSale = value;
  }

  shouldReturnToDashboardAfterSale(): boolean {
    return this.returnToDashboardAfterSale;
  }

  clearReturnToDashboardAfterSale(): void {
    this.returnToDashboardAfterSale = false;
  }

  async save(settings: AuctionSettings, auctionId?: string): Promise<string> {

    const now = new Date().toISOString();
    let activeAuctionId = auctionId;
    const user = await this.authService.waitForUser();
    const existingAuction = activeAuctionId
      ? await this.getAuctionById(activeAuctionId)
      : null;
    const ownerDetails = {
      createdBy: existingAuction?.createdBy || settings.createdBy || user?.uid || '',
      createdByEmail: existingAuction?.createdByEmail || settings.createdByEmail || user?.email || ''
    };

    if (activeAuctionId) {

      await this.firebase.update(
        this.auctionsCollection,
        activeAuctionId,
        {
          ...settings,
          ...ownerDetails,
          updatedAt: now
        }
      );

    } else {

      const auctionRef = await this.firebase.add(
        this.auctionsCollection,
        {
          ...settings,
          ...ownerDetails,
          createdAt: now,
          updatedAt: now
        }
      );

      activeAuctionId = auctionRef.id;

    }

    await this.setActiveAuction(activeAuctionId || '');

    return activeAuctionId || '';

  }

   async get(): Promise<AuctionSettings | null> {
    // Public routes resolve their auction explicitly from the URL. They must
    // never trigger an authenticated legacy-data migration.
    const user = await this.authService.waitForUser();
    if (!user) {
      this.activeAuction$.next(null);
      return null;
    }

    await this.migrateLegacyData();
    const selection = await this.getSelection();
    let auction: AuctionSettings | null = null;

    if (selection?.activeAuctionId) {
      try {
        auction = await this.getAuctionById(selection.activeAuctionId);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'You do not have access to this auction.') {
          throw error;
        }
        console.warn('Clearing a saved auction selection that this user can no longer access.', error);
      }

      if (!auction) {
        await this.firebase.delete(this.selectionPath(user.uid), 'current');
      }
    }

    const activeAuction = auction && selection?.activeAuctionId
      ? { ...auction, activeAuctionId: selection.activeAuctionId }
      : auction;
  this.activeAuction$.next(activeAuction);

  return activeAuction;

}

  async getActiveAuctionId(): Promise<string> {

    const current = await this.get();

    if (current?.activeAuctionId) {
      return current.activeAuctionId;
    }

    const auctions = await this.getAuctions();

    if (auctions.length !== 1 || !auctions[0].id) {
      return '';
    }

    await this.setActiveAuction(auctions[0].id);
    return auctions[0].id;

  }

  async getAuctionById(auctionId: string): Promise<AuctionSettings | null> {
    return await this.firebase.getById<AuctionSettings>(
      this.auctionsCollection,
      auctionId
    );
  }

  async getAuctions(): Promise<AuctionSettings[]> {
    const user = await this.authService.waitForUser();
    if (!user) return [];
    const isAdmin = this.authService.isAdmin(user);

    await this.migrateLegacyData();
    const auctions = await this.firebase.getAll<AuctionSettings>(this.auctionsCollection);

    return auctions
      .filter((auction) => auction.id !== 'current')
      .filter((auction) => !auction.id?.startsWith('current_'))
      .filter((auction) => isAdmin
        || !user?.uid
        || auction.createdBy === user.uid
        || (auction.authorizedUserIds || []).includes(user.uid)
        || (!!user.email && auction.createdByEmail?.toLowerCase() === user.email.toLowerCase()))
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  }

  async getPublicAuctions(): Promise<PublicAuctionSummary[]> {
    return this.firebase.post<PublicAuctionSummary[]>('/api/public/auctions', {});
  }

  async setActiveAuction(auctionId: string): Promise<void> {
    const auction = await this.firebase.getById<AuctionSettings>(
      this.auctionsCollection,
      auctionId
    );

    if (!auction) {
      return;
    }

    const now = new Date().toISOString();

    await this.firebase.set(this.selectionPath(), 'current', {
      activeAuctionId: auctionId,
      updatedAt: now
    });

    this.activeAuction$.next({
      ...auction,
      activeAuctionId: auctionId,
      updatedAt: now
    });
  }

  async deleteAuction(auctionId: string): Promise<void> {
    const current = await this.get();

    await this.firebase.post<void>(`/api/auctions/${encodeURIComponent(auctionId)}/delete`, {});
    this.firebase.clearReadCache();
    this.playerStore.invalidateAuction(auctionId);

    if (current?.id === auctionId || current?.activeAuctionId === auctionId) {
      await this.firebase.delete(this.selectionPath(), 'current');
      this.activeAuction$.next(null);
    }

  }

  /** Read-only data used by the public tournament watch link. */
  async getPublicTournament(auctionId: string, refreshMutableData = false): Promise<{
    auction: AuctionSettings | null;
    teams: Team[];
    players: Player[];
    bids: AuctionBid[];
    liveState: LiveAuctionState | null;
  }> {
    const auction = await this.getAuctionById(auctionId);
    if (!auction) {
      return { auction: null, teams: [], players: [], bids: [], liveState: null };
    }

    const [teams, players, bids, liveState] = await Promise.all([
      this.firebase.getAll<Team>(this.auctionCollection(auctionId, 'teams'), refreshMutableData),
      this.firebase.getAll<Player>(this.auctionCollection(auctionId, 'players'), refreshMutableData),
      this.firebase.getAll<AuctionBid>(this.auctionCollection(auctionId, 'bids'), refreshMutableData),
      auction.publicLiveViewEnabled === false
        ? Promise.resolve(null)
        : this.firebase.getById<LiveAuctionState>(this.auctionCollection(auctionId, 'liveState'), 'current')
    ]);
    return { auction, teams, players, bids, liveState };
  }

  /** Read-only player directory resolved from an opaque, share-only token. */
  async getPublicPlayers(publicToken: string): Promise<{
    auction: AuctionSettings | null;
    players: Player[];
  }> {
    if (!publicToken) return { auction: null, players: [] };

    const auction = await this.firebase.getOneByField<AuctionSettings>(
      this.auctionsCollection,
      'publicPlayerListToken',
      publicToken
    );
    if (!auction?.id || auction.publicPlayerListEnabled !== true) {
      return { auction: null, players: [] };
    }

    const players = await this.firebase.getAll<Player>(this.auctionCollection(auction.id, 'players'));
    return { auction, players };
  }

  async setPublicPlayerListEnabled(auctionId: string, enabled: boolean): Promise<{ token: string; slug: string }> {
    const auction = enabled ? await this.getAuctionById(auctionId) : null;
    const token = enabled ? this.createPublicToken() : '';
    const slug = enabled ? this.toPublicSlug(auction?.auctionName || '') : '';
    await this.firebase.update(this.auctionsCollection, auctionId, {
      publicPlayerListEnabled: enabled,
      publicPlayerListToken: token,
      publicPlayerListSlug: slug,
      updatedAt: new Date().toISOString()
    });
    return { token, slug };
  }

  async saveLiveState(state: LiveAuctionState, auctionId?: string): Promise<void> {
    const id = auctionId || await this.getActiveAuctionId();
    if (!id) return;

    // Keep writes from this app instance in invocation order. A slower earlier
    // request must never finish after and overwrite a newer live auction state.
    const previousWrite = this.liveStateWriteQueues.get(id) || Promise.resolve();
    const nextWrite = previousWrite.catch(() => undefined).then(() => {
      // Ensure consecutive state changes from this controller have distinct,
      // strictly increasing timestamps, even when they happen in one millisecond.
      const now = Date.now();
      const previousTimestamp = Date.parse(this.liveStateUpdatedAt.get(id) || '');
      const updatedAt = new Date(Number.isFinite(previousTimestamp) && now <= previousTimestamp
        ? previousTimestamp + 1
        : now).toISOString();
      this.liveStateUpdatedAt.set(id, updatedAt);
      return this.firebase.set(this.auctionCollection(id, 'liveState'), 'current', {
        ...state,
        updatedAt
      });
    });
    this.liveStateWriteQueues.set(id, nextWrite);

    try {
      await nextWrite;
    } finally {
      if (this.liveStateWriteQueues.get(id) === nextWrite) {
        this.liveStateWriteQueues.delete(id);
      }
    }
  }

  watchLiveState(auctionId: string, onChange: (state: LiveAuctionState | null) => void): Unsubscribe {
    return this.firebase.watchById<LiveAuctionState>(this.auctionCollection(auctionId, 'liveState'), 'current', onChange);
  }

  async updateAuctionAccess(auctionId: string, teamLimit: number, playerLimit: number, authorizedUserIds: string[] = []): Promise<void> {
    const user = await this.authService.waitForUser();
    if (!this.authService.isAdmin(user)) {
      throw new Error('Only an admin can assign auction access.');
    }

    await this.firebase.update(this.auctionsCollection, auctionId, {
      teamLimit,
      playerLimit,
      authorizedUserIds: [...new Set(authorizedUserIds)],
      updatedAt: new Date().toISOString()
    });
  }

  canManageAuction(auction: AuctionSettings | null, user = this.authService.currentUser$.value): boolean {
    if (!auction || !user?.active) return false;
    return this.authService.isAdmin(user)
      || auction.createdBy === user.uid
      || (auction.authorizedUserIds || []).includes(user.uid)
      || (!!auction.createdByEmail
        && !!user.email
        && auction.createdByEmail.toLowerCase() === user.email.toLowerCase());
  }

  async setPlayerFormFields(auctionId: string, settings: PlayerFormFieldSettings): Promise<void> {
    const user = await this.authService.waitForUser();
    const auction = await this.getAuctionById(auctionId);
    if (!this.canManageAuction(auction, user)) {
      throw new Error('You do not have permission to change this auction.');
    }

    await this.firebase.update(this.auctionsCollection, auctionId, {
      playerFormFields: settings,
      updatedAt: new Date().toISOString()
    });

    const activeAuction = this.activeAuction$.value;
    if (activeAuction && (activeAuction.id === auctionId || activeAuction.activeAuctionId === auctionId)) {
      this.activeAuction$.next({ ...activeAuction, playerFormFields: settings });
    }
  }
  
  async saveBid(bid: AuctionBid): Promise<void> {

    const { id: _id, ...data } = bid;

    const auctionId = data.auctionId || await this.getActiveAuctionId();
    if (!auctionId) return;
    const payload: Omit<AuctionBid, 'id'> = {
      ...data,
      auctionId
    };

    const bidCollection = this.auctionCollection(auctionId, 'bids');

    // A player can only be sold once. Using a deterministic id makes a repeated
    // Sold click (or a retry after a slow network response) idempotent.
    if (payload.sold && payload.playerId) {
      await this.firebase.set(bidCollection, `sold_${payload.playerId}`, payload);
      return;
    }

    await this.firebase.add(bidCollection, payload);

  }

  async sellPlayer(playerId: string, teamId: string, bidAmount: number): Promise<void> {
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) throw new Error('Select an auction before recording a sale.');
    await this.firebase.post(`/api/auctions/${encodeURIComponent(auctionId)}/sales`, {
      playerId,
      teamId,
      bidAmount
    });
    this.clearAuctionTransactionCaches(auctionId);
  }

  async getBids(): Promise<AuctionBid[]> {

    const activeAuctionId = await this.getActiveAuctionId();
    return activeAuctionId
      ? this.firebase.getAll<AuctionBid>(this.auctionCollection(activeAuctionId, 'bids'))
      : [];
  }

  async getSoldPlayers(): Promise<AuctionBid[]> {

    const bids = await this.getBids();

    return bids.filter(
      bid => bid.sold
    );

  }

  async getTeamPlayers(teamId: string): Promise<AuctionBid[]> {

    const bids = await this.getBids();

    return bids.filter(

      bid =>

        bid.teamId === teamId &&

        bid.sold

    );

  }

  async getPlayerHistory(playerId: string): Promise<AuctionBid[]> {

    const bids = await this.getBids();

    return bids.filter(

      bid =>

        bid.playerId === playerId

    );

  }

  async deletePlayerBids(playerId: string): Promise<void> {
    const bids = await this.getPlayerHistory(playerId);
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) return;

    await Promise.all(
      bids
        .filter((bid) => !!bid.id)
        .map((bid) => this.firebase.delete(this.auctionCollection(auctionId, 'bids'), bid.id!))
    );
  }

  async setRegistrationLinkEnabled(auctionId: string, enabled: boolean): Promise<void> {
    await this.firebase.update(this.auctionsCollection, auctionId, {
      registrationLinkEnabled: enabled,
      updatedAt: new Date().toISOString()
    });
  }

  async setRegistrationPaymentSettings(auctionId: string, enabled: boolean, amount: number): Promise<void> {
    await this.firebase.update(this.auctionsCollection, auctionId, {
      registrationPaymentEnabled: enabled,
      registrationPaymentAmount: enabled ? amount : 0,
      updatedAt: new Date().toISOString()
    });

    const activeAuction = this.activeAuction$.value;
    if (activeAuction && (activeAuction.id === auctionId || activeAuction.activeAuctionId === auctionId)) {
      this.activeAuction$.next({
        ...activeAuction,
        registrationPaymentEnabled: enabled,
        registrationPaymentAmount: enabled ? amount : 0
      });
    }
  }

  /** Registration and payment reporting must always be read inside one auction. */
  async getPlayersForAuction(auctionId: string): Promise<Player[]> {
    if (!auctionId) return [];
    const user = await this.authService.waitForUser();
    if (!user?.uid) return [];
    return this.playerStore.getOrLoad(
      user.uid,
      auctionId,
      () => this.firebase.getAll<Player>(this.auctionCollection(auctionId, 'players'))
    );
  }

  async setPublicLiveViewEnabled(auctionId: string, enabled: boolean): Promise<void> {
    await this.firebase.update(this.auctionsCollection, auctionId, {
      publicLiveViewEnabled: enabled,
      updatedAt: new Date().toISOString()
    });
  }

  async deleteTeamBids(teamId: string): Promise<void> {
    const bids = await this.getBids();
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) return;

    await Promise.all(
      bids
        .filter((bid) => bid.teamId === teamId && !!bid.id)
        .map((bid) => this.firebase.delete(this.auctionCollection(auctionId, 'bids'), bid.id!))
    );
  }

  async deleteBid(bidId: string): Promise<void> {
    const auctionId = await this.getActiveAuctionId();
    if (auctionId) await this.firebase.delete(this.auctionCollection(auctionId, 'bids'), bidId);
  }

  async undoBid(bidId: string): Promise<void> {
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) throw new Error('Select an auction before undoing a sale.');
    await this.firebase.post(
      `/api/auctions/${encodeURIComponent(auctionId)}/bids/${encodeURIComponent(bidId)}/undo`,
      {}
    );
    this.clearAuctionTransactionCaches(auctionId);
  }

  async changeSoldBidStatus(bidId: string, status: 'Available' | 'Unsold'): Promise<void> {
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) throw new Error('Select an auction before changing a player status.');
    await this.firebase.post(
      `/api/auctions/${encodeURIComponent(auctionId)}/bids/${encodeURIComponent(bidId)}/status`,
      { status }
    );
    this.clearAuctionTransactionCaches(auctionId);
  }

  private clearAuctionTransactionCaches(auctionId: string): void {
    this.firebase.clearReadCache(this.auctionCollection(auctionId, 'players'));
    this.firebase.clearReadCache(this.auctionCollection(auctionId, 'teams'));
    this.firebase.clearReadCache(this.auctionCollection(auctionId, 'bids'));
    this.playerStore.invalidateAuction(auctionId);
  }

  async syncPlayerBidDetails(player: Player): Promise<void> {
    if (!player.id) return;
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) return;
    await this.firebase.post(
      `/api/auctions/${encodeURIComponent(auctionId)}/bids/sync-player`,
      {
        playerId: player.id,
        playerName: `${player.firstName} ${player.lastName}`.trim(),
        mobile: player.mobile,
        jerseyNumber: player.jerseyNumber,
        tshirtSize: player.tshirtSize,
        photoUrl: player.photo
      }
    );
  }

  async syncTeamBidDetails(teamId: string, teamName: string): Promise<void> {
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) return;
    await this.firebase.post(
      `/api/auctions/${encodeURIComponent(auctionId)}/bids/sync-team`,
      { teamId, teamName }
    );
  }

  async clearAuctionHistory(): Promise<void> {

    const bids = await this.getBids();
    const auctionId = await this.getActiveAuctionId();
    if (!auctionId) return;

    for (const bid of bids) {

      if (!bid.id) {
        continue;
      }

      await this.firebase.delete(

        this.auctionCollection(auctionId, 'bids'),

        bid.id

      );

    }

  }

  setSelectedPlayer(playerId: string, playerName: string): void {
    this.selectedPlayer$.next({ id: playerId, name: playerName });
  }

  setSelectedCategory(categoryId: string): void {
    this.selectedCategoryId$.next(categoryId);
  }

  startCombinedAuction(): void {
    this.clearSelectedPlayer();
    this.setSelectedCategory('');
    this.auctionScope$.next('combined');
  }

  startCategoryAuction(categoryId: string): void {
    this.setSelectedCategory(categoryId);
    this.auctionScope$.next('category');
  }

  clearSelectedPlayer(): void {
    this.selectedPlayer$.next(null);
  }

  getSelectedPlayer() {
    return this.selectedPlayer$.asObservable();
  }

  auctionCollection(auctionId: string, name: string): string {
    return `${this.auctionsCollection}/${auctionId}/${name}`;
  }

  private createPublicToken(): string {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  private toPublicSlug(value: string): string {
    const slug = value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug || 'cricket-auction';
  }

  private selectionPath(userId?: string): string {
    const uid = userId || this.authService.currentUser$.value?.uid || 'anonymous';
    return `users/${uid}/${this.selectionCollection}`;
  }

  private async getSelection(): Promise<{ activeAuctionId?: string } | null> {
    // Guards can run in parallel during the first navigation. Wait until
    // Firebase Auth restores the user before building the user-scoped path.
    const user = await this.authService.waitForUser();
    if (!user?.uid) return null;

    const selectionPath = this.selectionPath(user.uid);
    const selection = await this.firebase.getById<{ activeAuctionId?: string }>(selectionPath, 'current');
    if (selection?.activeAuctionId) return selection;

    // Preserve the active auction chosen before the new layout was introduced.
    const legacyKey = `current_${user.uid}`;
    const legacy = await this.firebase.getById<AuctionSettings>(this.legacySettingsCollection, legacyKey);
    if (legacy?.activeAuctionId) {
      await this.firebase.set(selectionPath, 'current', { activeAuctionId: legacy.activeAuctionId });
      return { activeAuctionId: legacy.activeAuctionId };
    }
    return null;
  }

  /** Copies the old flat collections once, without deleting any existing data. */
  private async migrateLegacyData(): Promise<void> {
    const user = await this.authService.waitForUser();
    if (!this.authService.isAdmin(user)) return;

    const migration = await this.firebase.getById<{ completed?: boolean }>('appSettings', 'auctionDataStructureV2');
    if (migration?.completed) return;

    const legacyAuctions = await this.firebase.getAll<AuctionSettings>(this.legacySettingsCollection);
    const auctions = legacyAuctions.filter((auction) => auction.id && auction.id !== 'current' && !auction.id.startsWith('current_'));
    for (const auction of auctions) {
      const auctionId = auction.id!;
      await this.firebase.set(this.auctionsCollection, auctionId, auction);
      await this.copyLegacyCollection('teams', auctionId, 'teams');
      await this.copyLegacyCollection('players', auctionId, 'players');
      await this.copyLegacyCollection('bids', auctionId, 'bids');
      await this.copyLegacyCollection('playerCategories', auctionId, 'categories');
    }
    await this.firebase.set('appSettings', 'auctionDataStructureV2', {
      completed: true,
      completedAt: new Date().toISOString()
    });
  }

  private async copyLegacyCollection(source: string, auctionId: string, destination: 'teams' | 'players' | 'bids' | 'categories'): Promise<void> {
    const records = await this.firebase.getAll<{ id?: string; auctionId?: string }>(source);
    await Promise.all(records
      .filter((record) => record.id && record.auctionId === auctionId)
      .map((record) => this.firebase.set(this.auctionCollection(auctionId, destination), record.id!, record)));
  }

}
