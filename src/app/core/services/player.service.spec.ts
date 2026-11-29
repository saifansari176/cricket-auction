import { TestBed } from '@angular/core/testing';

import { PlayerService } from './player.service';
import { AuctionService } from './auction.service';
import { FirebaseService } from './firestore.service';
import { Player } from '../models/player';

describe('PlayerService', () => {
  let service: PlayerService;
  let auctionService: AuctionService;
  let firebase: FirebaseService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(PlayerService);
    auctionService = TestBed.inject(AuctionService);
    firebase = TestBed.inject(FirebaseService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('marks a player unsold through the atomic auction endpoint', async () => {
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
      status: 'Unsold'
    };
    spyOn(auctionService, 'getActiveAuctionId').and.resolveTo('auction-1');
    const post = spyOn(firebase, 'post').and.resolveTo(player);
    const clearReadCache = spyOn(firebase, 'clearReadCache');

    const result = await service.markUnsold('player-1');

    expect(result).toEqual(player);
    expect(post).toHaveBeenCalledOnceWith(
      '/api/auctions/auction-1/players/player-1/mark-unsold',
      {}
    );
    const playerCollectionCalls = clearReadCache.calls.allArgs().filter(
      ([collectionName]) => collectionName === 'auctions/auction-1/players'
    );
    expect(playerCollectionCalls.length).toBe(1);
  });

  it('does not call the backend when no auction is selected', async () => {
    spyOn(auctionService, 'getActiveAuctionId').and.resolveTo('');
    const post = spyOn(firebase, 'post');

    const result = await service.markUnsold('player-1');

    expect(result).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
