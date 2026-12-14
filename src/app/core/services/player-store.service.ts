import { Injectable } from '@angular/core';
import { Player } from '../models/player';

/**
 * Shares the authenticated players response between route components.
 * The cache is scoped to one signed-in user and one selected auction.
 */
@Injectable({ providedIn: 'root' })
export class PlayerStoreService {
  private readonly cache = new Map<string, Player[]>();
  private readonly pendingLoads = new Map<string, Promise<Player[]>>();
  private activeKey = '';
  private generation = 0;

  async getOrLoad(userId: string, auctionId: string, loader: () => Promise<Player[]>): Promise<Player[]> {
    const key = this.getKey(userId, auctionId);
    if (this.activeKey && this.activeKey !== key) this.clear();
    this.activeKey = key;

    const cached = this.cache.get(key);
    if (cached) return this.clonePlayers(cached);

    const pending = this.pendingLoads.get(key);
    if (pending) return this.clonePlayers(await pending);

    const generation = this.generation;
    const request = loader()
      .then((players) => {
        if (generation === this.generation && this.activeKey === key) {
          this.cache.set(key, this.clonePlayers(players));
        }
        return this.clonePlayers(players);
      })
      .finally(() => {
        if (this.pendingLoads.get(key) === request) this.pendingLoads.delete(key);
      });

    this.pendingLoads.set(key, request);
    return request;
  }

  upsertPlayer(userId: string, auctionId: string, player: Player): void {
    const key = this.getKey(userId, auctionId);
    const players = this.cache.get(key);
    if (!players) return;

    const index = players.findIndex((item) => item.id === player.id);
    if (index >= 0) {
      const updated = [...players];
      updated[index] = { ...player };
      this.cache.set(key, updated);
    } else {
      this.cache.set(key, [...players, { ...player }]);
    }
  }

  removePlayer(userId: string, auctionId: string, playerId: string): void {
    const key = this.getKey(userId, auctionId);
    const players = this.cache.get(key);
    if (players) this.cache.set(key, players.filter((player) => player.id !== playerId));
  }

  invalidateAuction(auctionId: string): void {
    if (this.activeKey.endsWith(`::${auctionId}`)) this.clear();
  }

  clear(): void {
    this.generation++;
    this.cache.clear();
    this.pendingLoads.clear();
    this.activeKey = '';
  }

  private getKey(userId: string, auctionId: string): string {
    return `${userId}::${auctionId}`;
  }

  private clonePlayers(players: Player[]): Player[] {
    return players.map((player) => ({ ...player }));
  }
}
