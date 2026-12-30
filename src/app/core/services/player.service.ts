import { Injectable } from '@angular/core';
import { Player } from '../models/player';
import { AuctionService } from './auction.service';
import { FirebaseService } from './firestore.service';
import { PlayerStoreService } from './player-store.service';

@Injectable({
  providedIn: 'root'
})
export class PlayerService {
  private collection = 'players';
  constructor(
    private firebase: FirebaseService,
    private auctionService: AuctionService,
    private playerStore: PlayerStoreService
  ) { }

  async getPlayers(): Promise<Player[]> {
    const user = await this.auctionService.authService.waitForUser();
    if (!user?.uid) return [];

    const activeAuctionId = await this.auctionService.getActiveAuctionId();
    if (!activeAuctionId) return [];

    return this.auctionService.getPlayersForAuction(activeAuctionId);
  }

  async updateAuctionDefaultsForPlayers(
    auctionId: string,
    baseBid: number,
    bidIncreaseBy: number
  ): Promise<void> {
    if (!auctionId) {
      return;
    }

    const players = await this.auctionService.getPlayersForAuction(auctionId);
    const price = Number(baseBid || 0);
    const increment = Number(bidIncreaseBy || 0);

    const updatedPlayers = players.filter((player) => !player.categoryId && player.id)
      .map((player) => ({ ...player, auctionId, baseBid: price, bidIncreaseBy: increment }));

    try {
      await Promise.all(updatedPlayers.map((player) =>
        this.firebase.update(this.auctionCollection(auctionId), player.id!, player)
      ));
    } catch (error) {
      // A partial batch may already have committed. Never keep that old roster cached.
      this.playerStore.invalidateAuction(auctionId);
      throw error;
    }

    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) {
      updatedPlayers.forEach((player) => this.playerStore.upsertPlayer(user.uid, auctionId, player));
    }
  }

 async getPlayerById(id: string): Promise<Player | null> {

    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return null;
    const players = await this.auctionService.getPlayersForAuction(auctionId);
    return players.find((player) => player.id === id) || null;

  }

  async savePlayer(player: Player): Promise<boolean> {
    const activeAuctionId = await this.auctionService.getActiveAuctionId();

    player.auctionId = player.auctionId || activeAuctionId;

    if (!player.auctionId) return false;

    const user = await this.auctionService.authService.waitForUser();
    if (!user) {
      await this.firebase.post<{ id: string }>(
        `/api/public/auctions/${encodeURIComponent(player.auctionId)}/registrations`,
        { ...player, mobile: player.mobile.trim() }
      );
      return true;
    }

    if (!await this.canAddPlayer(player.auctionId)) return false;

    const { id, ...playerData } = player;
    const mobile = player.mobile.trim();

    // Mobile number is unique within an auction. The transaction prevents two
    // concurrent submissions from both passing a separate read-before-write.
    // Keep mobile as the unique business key, not as the public document ID.
    const playerId = crypto.randomUUID();
    const created = await this.firebase.createIfNoMatchingField(
      this.auctionCollection(player.auctionId),
      playerId,
      'mobile',
      mobile,
      { ...playerData, mobile }
    );
    if (created) {
      this.playerStore.upsertPlayer(user.uid, player.auctionId, {
        ...playerData,
        id: playerId,
        auctionId: player.auctionId,
        mobile
      });
    }
    return created;

  }

  async isMobileRegistered(auctionId: string, mobile: string): Promise<boolean> {
    const normalizedMobile = mobile.trim();
    if (!auctionId || !normalizedMobile) return false;

    const user = await this.auctionService.authService.waitForUser();
    if (!user) {
      const result = await this.firebase.post<{ mobileRegistered: boolean }>(
        `/api/public/auctions/${encodeURIComponent(auctionId)}/registration-check`,
        { mobile: normalizedMobile }
      );
      return result.mobileRegistered;
    }

    const players = await this.auctionService.getPlayersForAuction(auctionId);
    return players.some((player) => player.mobile.trim() === normalizedMobile);
  }

  async canAddPlayer(auctionId?: string): Promise<boolean> {
    const user = await this.auctionService.authService.waitForUser();
    if (!user && auctionId) {
      const result = await this.firebase.post<{ canRegister: boolean }>(
        `/api/public/auctions/${encodeURIComponent(auctionId)}/registration-check`,
        {}
      );
      return result.canRegister;
    }
    if (this.auctionService.authService.isAdmin(user)) return true;

    const selectedAuction = auctionId ? null : await this.auctionService.get();
    const resolvedAuctionId = auctionId || selectedAuction?.activeAuctionId || selectedAuction?.id;
    const auction = resolvedAuctionId
      ? await this.auctionService.getAuctionById(resolvedAuctionId)
      : selectedAuction;
    const players = resolvedAuctionId
      ? await this.auctionService.getPlayersForAuction(resolvedAuctionId)
      : [];
    const playerLimit = Number(auction?.playerLimit ?? 10);

    return players.length < playerLimit;
  }

async deletePlayer(id: string) {

    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return;

    await this.auctionService.deletePlayerBids(id);
    await this.firebase.delete(this.auctionCollection(auctionId), id);
    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) this.playerStore.removePlayer(user.uid, auctionId, id);

  }

 async updatePlayer(player: Player) {

    if (!player.id) return;

    player.auctionId = player.auctionId || await this.auctionService.getActiveAuctionId();
    if (!player.auctionId) return;

    await this.firebase.update(
      this.auctionCollection(player.auctionId),
      player.id,
      player
    );
    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) this.playerStore.upsertPlayer(user.uid, player.auctionId, player);

  }

 async markSold(
    playerId: string,
    teamId: string,
    bid: number
  ) {

    const player = await this.getPlayerById(playerId);

    if (!player) return;

    player.status = 'Sold';

    player.soldToTeamId = teamId;

    player.soldPrice = bid;

    await this.updatePlayer(player);

  }

 async markUnsold(playerId: string): Promise<Player | null> {
    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return null;

    const player = await this.firebase.post<Player>(
      `/api/auctions/${encodeURIComponent(auctionId)}/players/${encodeURIComponent(playerId)}/mark-unsold`,
      {}
    );
    this.firebase.clearReadCache(this.auctionCollection(auctionId));
    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) this.playerStore.upsertPlayer(user.uid, auctionId, player);
    return player;
  }

  async markAvailable(playerId: string): Promise<Player | null> {
    const auctionId = await this.auctionService.getActiveAuctionId();
    if (!auctionId) return null;

    const player = await this.firebase.post<Player>(
      `/api/auctions/${encodeURIComponent(auctionId)}/players/${encodeURIComponent(playerId)}/mark-available`,
      {}
    );
    this.firebase.clearReadCache(this.auctionCollection(auctionId));
    const user = await this.auctionService.authService.waitForUser();
    if (user?.uid) this.playerStore.upsertPlayer(user.uid, auctionId, player);
    return player;
  }

 async getAvailablePlayers(): Promise<Player[]> {

    const players = await this.getPlayers();
    const availablePlayers = players.filter(
      p => p.status === 'Available'
    );
    
    return this.shuffleArray(availablePlayers);

  }

  private shuffleArray<T>(array: T[]): T[] {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }

  private auctionCollection(auctionId: string): string {
    return this.auctionService.auctionCollection(auctionId, this.collection);
  }

}
