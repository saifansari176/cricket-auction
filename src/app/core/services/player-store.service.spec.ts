import { TestBed } from '@angular/core/testing';
import { Player } from '../models/player';
import { PlayerStoreService } from './player-store.service';

describe('PlayerStoreService', () => {
  let service: PlayerStoreService;

  const player: Player = {
    id: 'player-1',
    auctionId: 'auction-1',
    firstName: 'Alex',
    lastName: 'Batter',
    mobile: '1234567890',
    jerseyNumber: '1',
    playerType: 'Batsman',
    tshirtSize: 'M',
    trouserSize: 'M',
    photo: '',
    note: '',
    baseBid: 100,
    status: 'Available'
  };

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(PlayerStoreService);
  });

  it('loads players once and reuses the cached response', async () => {
    const loader = jasmine.createSpy('loader').and.returnValue(Promise.resolve([player]));

    const first = await service.getOrLoad('user-1', 'auction-1', loader);
    const second = await service.getOrLoad('user-1', 'auction-1', loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(first).toEqual([player]);
    expect(second).toEqual([player]);
  });

  it('deduplicates simultaneous requests for the same user and auction', async () => {
    let resolveLoad!: (players: Player[]) => void;
    const loader = jasmine.createSpy('loader').and.returnValue(
      new Promise<Player[]>((resolve) => { resolveLoad = resolve; })
    );

    const firstRequest = service.getOrLoad('user-1', 'auction-1', loader);
    const secondRequest = service.getOrLoad('user-1', 'auction-1', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoad([player]);
    const [first, second] = await Promise.all([firstRequest, secondRequest]);

    expect(first).toEqual([player]);
    expect(second).toEqual([player]);
  });

  it('does not reuse data across users or auctions', async () => {
    const loader = jasmine.createSpy('loader').and.returnValue(Promise.resolve([player]));

    await service.getOrLoad('user-1', 'auction-1', loader);
    await service.getOrLoad('user-2', 'auction-1', loader);
    await service.getOrLoad('user-2', 'auction-2', loader);
    await service.getOrLoad('user-1', 'auction-1', loader);

    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('reloads after the auction cache is invalidated', async () => {
    const loader = jasmine.createSpy('loader').and.returnValue(Promise.resolve([player]));

    await service.getOrLoad('user-1', 'auction-1', loader);
    service.invalidateAuction('auction-1');
    await service.getOrLoad('user-1', 'auction-1', loader);

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('updates and removes players from an already loaded response', async () => {
    await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([player]));
    service.upsertPlayer('user-1', 'auction-1', { ...player, firstName: 'Updated' });

    const updated = await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([]));
    expect(updated[0].firstName).toBe('Updated');

    service.removePlayer('user-1', 'auction-1', 'player-1');
    const removed = await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([]));
    expect(removed).toEqual([]);
  });

  it('replays a successful update that happens while the initial read is pending', async () => {
    let resolveLoad!: (players: Player[]) => void;
    const request = service.getOrLoad('user-1', 'auction-1', () =>
      new Promise<Player[]>((resolve) => { resolveLoad = resolve; })
    );

    service.upsertPlayer('user-1', 'auction-1', { ...player, firstName: 'Saved update' });
    resolveLoad([player]);

    const result = await request;
    expect(result[0].firstName).toBe('Saved update');
    expect(await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([])))
      .toEqual([{ ...player, firstName: 'Saved update' }]);
  });

  it('does not restore a deleted player when delete happens during the initial read', async () => {
    let resolveLoad!: (players: Player[]) => void;
    const request = service.getOrLoad('user-1', 'auction-1', () =>
      new Promise<Player[]>((resolve) => { resolveLoad = resolve; })
    );

    service.removePlayer('user-1', 'auction-1', 'player-1');
    resolveLoad([player]);

    expect(await request).toEqual([]);
    expect(await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([]))).toEqual([]);
  });

  it('does not cache a response after the auction is invalidated', async () => {
    let resolveLoad!: (players: Player[]) => void;
    const loader = jasmine.createSpy('loader').and.returnValues(
      new Promise<Player[]>((resolve) => { resolveLoad = resolve; }),
      Promise.resolve([])
    );
    const request = service.getOrLoad('user-1', 'auction-1', loader);

    service.invalidateAuction('auction-1');
    resolveLoad([player]);

    expect(await request).toEqual([]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('returns copies so page-level changes do not mutate the stored response', async () => {
    await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([player]));
    const pagePlayers = await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([]));
    pagePlayers[0].firstName = 'Changed locally';

    const sharedPlayers = await service.getOrLoad('user-1', 'auction-1', () => Promise.resolve([]));
    expect(sharedPlayers[0].firstName).toBe('Alex');
  });
});
