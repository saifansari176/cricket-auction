import { Injectable } from '@angular/core';
import { Player } from '../models/player';

interface PendingPlayerLoad {
  version: number;
  promise: Promise<Player[]>;
}

/**
 * Shared in-memory player data, isolated by signed-in user and auction.
 * Concurrent reads are deduplicated; mutations are replayed over in-flight
 * reads; invalidated reads retry instead of returning stale data.
 */
@Injectable({ providedIn: 'root' })
export class PlayerStoreService {
  private readonly cache = new Map<string, Player[]>();
  private readonly pendingLoads = new Map<string, PendingPlayerLoad>();
  private readonly pendingMutations = new Map<string, Array<(players: Player[]) => Player[]>>();
  private readonly versions = new Map<string, number>();
  private readonly maxCachedAuctions = 5;
  private generation = 0;

  async getOrLoad(userId: string, auctionId: string, loader: () => Promise<Player[]>): Promise<Player[]> {
    if (!userId || !auctionId) return [];

    const key = this.getKey(userId, auctionId);
    const version = this.getVersion(key);
    const cached = this.cache.get(key);
    if (cached) {
      this.touchCacheEntry(key, cached);
      return this.clonePlayers(cached);
    }

    const generation = this.generation;
    const existing = this.pendingLoads.get(key);
    if (existing?.version === version) {
      const result = await existing.promise;
      if (generation !== this.generation) return [];
      if (version !== this.getVersion(key)) return this.getOrLoad(userId, auctionId, loader);
      return this.clonePlayers(result);
    }

    const request = loader()
      .then((loadedPlayers) => {
        let players = this.clonePlayers(loadedPlayers);
        if (generation === this.generation && version === this.getVersion(key)) {
          const mutations = this.pendingMutations.get(key) || [];
          players = mutations.reduce((current, mutation) => mutation(current), players);
          this.setCacheEntry(key, players);
          this.pendingMutations.delete(key);
        }
        return this.clonePlayers(players);
      })
      .finally(() => {
        if (this.pendingLoads.get(key)?.promise === request) this.pendingLoads.delete(key);
      });

    this.pendingLoads.set(key, { version, promise: request });
    const result = await request;

    if (generation !== this.generation) return [];
    if (version !== this.getVersion(key)) return this.getOrLoad(userId, auctionId, loader);
    return this.clonePlayers(result);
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
      this.setCacheEntry(key, update(players));
    } else if (this.pendingLoads.get(key)?.version === this.getVersion(key)) {
      this.queueMutation(key, update);
    }
  }

  removePlayer(userId: string, auctionId: string, playerId: string): void {
    const key = this.getKey(userId, auctionId);
    const remove = (players: Player[]): Player[] => players.filter((player) => player.id !== playerId);
    const players = this.cache.get(key);

    if (players) {
      this.setCacheEntry(key, remove(players));
    } else if (this.pendingLoads.get(key)?.version === this.getVersion(key)) {
      this.queueMutation(key, remove);
    }
  }

  invalidateAuction(auctionId: string): void {
    const keys = new Set([
      ...this.cache.keys(),
      ...this.pendingLoads.keys(),
      ...this.pendingMutations.keys()
    ]);

    for (const key of keys) {
      if (!this.isAuctionKey(key, auctionId)) continue;
      this.versions.set(key, this.getVersion(key) + 1);
      this.cache.delete(key);
      this.pendingLoads.delete(key);
      this.pendingMutations.delete(key);
    }
  }

  clear(): void {
    this.generation++;
    this.cache.clear();
    this.pendingLoads.clear();
    this.pendingMutations.clear();
    this.versions.clear();
  }

  private queueMutation(key: string, mutation: (players: Player[]) => Player[]): void {
    const mutations = this.pendingMutations.get(key) || [];
    mutations.push(mutation);
    this.pendingMutations.set(key, mutations);
  }

  private setCacheEntry(key: string, players: Player[]): void {
    this.cache.delete(key);
    this.cache.set(key, this.clonePlayers(players));
    while (this.cache.size > this.maxCachedAuctions) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }

  private touchCacheEntry(key: string, players: Player[]): void {
    this.cache.delete(key);
    this.cache.set(key, players);
  }

  private getVersion(key: string): number {
    return this.versions.get(key) || 0;
  }

  private getKey(userId: string, auctionId: string): string {
    return JSON.stringify([userId, auctionId]);
  }

  private isAuctionKey(key: string, auctionId: string): boolean {
    try {
      const [, keyAuctionId] = JSON.parse(key) as [string, string];
      return keyAuctionId === auctionId;
    } catch {
      return false;
    }
  }

  private clonePlayers(players: Player[]): Player[] {
    return players.map((player) => ({ ...player }));
  }
}
