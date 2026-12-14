import { Injectable } from '@angular/core';
import { Player } from '../models/player';

/**
 * In-memory source of truth for the signed-in user's selected auction players.
 * Requests are deduplicated and successful mutations are replayed over an
 * in-flight read so an older response cannot undo a recent edit or delete.
 */
@Injectable({ providedIn: 'root' })
export class PlayerStoreService {
  private readonly cache = new Map<string, Player[]>();
  private readonly pendingLoads = new Map<string, Promise<Player[]>>();
  private readonly pendingMutations = new Map<string, Array<(players: Player[]) => Player[]>>();
  private activeKey = '';
  private generation = 0;

  async getOrLoad(userId: string, auctionId: string, loader: () => Promise<Player[]>): Promise<Player[]> {
    if (!userId || !auctionId) return [];

    const key = this.getKey(userId, auctionId);
    if (this.activeKey && this.activeKey !== key) this.clear();
    this.activeKey = key;

    const cached = this.cache.get(key);
    if (cached) return this.clonePlayers(cached);

    const pending = this.pendingLoads.get(key);
    if (pending) return this.clonePlayers(await pending);

    const generation = this.generation;
    const request = loader()
      .then((loadedPlayers) => {
        let players = this.clonePlayers(loadedPlayers);
        if (generation === this.generation && this.activeKey === key) {
          const mutations = this.pendingMutations.get(key) || [];
          players = mutations.reduce((current, mutation) => mutation(current), players);
          this.cache.set(key, this.clonePlayers(players));
          this.pendingMutations.delete(key);
        }
        return this.clonePlayers(players);
      })
      .finally(() => {
        if (this.pendingLoads.get(key) === request) this.pendingLoads.delete(key);
      });

    this.pendingLoads.set(key, request);
    return this.clonePlayers(await request);
  }

  upsertPlayer(userId: string, auctionId: string, player: Player): void {
    const key = this.getKey(userId, auctionId);
    const update = (players: Player[]): Player[] => {
      const index = players.findIndex((item) => item.id === player.id);
      if (index < 0) return [...players, { ...player }];
      const next = [...players];
      next[index] = { ...player };
      return next;
    };

    const players = this.cache.get(key);
    if (players) {
      this.cache.set(key, update(players));
    } else if (this.activeKey === key && this.pendingLoads.has(key)) {
      this.queueMutation(key, update);
    }
  }

  removePlayer(userId: string, auctionId: string, playerId: string): void {
    const key = this.getKey(userId, auctionId);
    const remove = (players: Player[]): Player[] => players.filter((player) => player.id !== playerId);
    const players = this.cache.get(key);

    if (players) {
      this.cache.set(key, remove(players));
    } else if (this.activeKey === key && this.pendingLoads.has(key)) {
      this.queueMutation(key, remove);
    }
  }

  invalidateAuction(auctionId: string): void {
    if (this.activeKey === this.getKeySuffix(auctionId)) this.clear();
  }

  clear(): void {
    this.generation++;
    this.cache.clear();
    this.pendingLoads.clear();
    this.pendingMutations.clear();
    this.activeKey = '';
  }

  private queueMutation(key: string, mutation: (players: Player[]) => Player[]): void {
    const mutations = this.pendingMutations.get(key) || [];
    mutations.push(mutation);
    this.pendingMutations.set(key, mutations);
  }

  private getKey(userId: string, auctionId: string): string {
    return JSON.stringify([userId, auctionId]);
  }

  private getKeySuffix(auctionId: string): string {
    // Keys are JSON tuples, so compare the decoded auction ID rather than
    // relying on a delimiter that could also appear in a user/auction ID.
    try {
      const [, activeAuctionId] = JSON.parse(this.activeKey) as [string, string];
      return activeAuctionId === auctionId ? this.activeKey : '';
    } catch {
      return '';
    }
  }

  private clonePlayers(players: Player[]): Player[] {
    return players.map((player) => ({ ...player }));
  }
}
