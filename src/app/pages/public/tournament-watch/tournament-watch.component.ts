import { CommonModule, isPlatformBrowser } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Inject, NgZone, OnDestroy, OnInit, PLATFORM_ID } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AuctionBid } from '../../../core/models/bid';
import { AuctionSettings } from '../../../core/models/auction-settings';
import { Player } from '../../../core/models/player';
import { Team } from '../../../core/models/team';
import { AuctionService, LiveAuctionResultEvent, LiveAuctionState } from '../../../core/services/auction.service';
import { ImagePreviewService } from '../../../shared/image-preview/image-preview.service';
import { Unsubscribe } from 'firebase/firestore';

@Component({
  selector: 'app-tournament-watch',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './tournament-watch.component.html',
  styleUrl: './tournament-watch.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TournamentWatchComponent implements OnInit, OnDestroy {
  auction: AuctionSettings | null = null;
  teams: Team[] = [];
  players: Player[] = [];
  bids: AuctionBid[] = [];
  latestSales: AuctionBid[] = [];
  currentPlayer?: Player;
  highestTeam?: Team;
  unsoldPlayers: Player[] = [];
  totalSpent = 0;
  liveState: LiveAuctionState | null = null;
  loading = true;
  notFound = false;
  resultEvent: LiveAuctionResultEvent | null = null;
  resultAnimationVisible = false;
  expandedMobileTeamId: string | null = null;
  private auctionId = '';
  private liveStateSubscription?: Unsubscribe;
  private resultPlayerId = '';
  private lastResultEventId = '';
  private lastLiveStateUpdatedAt = '';
  private dataLoadSequence = 0;
  private readonly soldBidsByTeam = new Map<string, AuctionBid[]>();
  private readonly spentByTeamId = new Map<string, number>();
  private readonly playerPhotoById = new Map<string, string>();

  constructor(
    private route: ActivatedRoute,
    private auctionService: AuctionService,
    private imagePreview: ImagePreviewService,
    private zone: NgZone,
    private changeDetector: ChangeDetectorRef,
    @Inject(PLATFORM_ID) private platformId: object
  ) {}

  ngOnInit(): void {
    this.auctionId = this.route.snapshot.paramMap.get('auctionId') || '';
    void this.load();
  }

  ngOnDestroy(): void {
    this.stopLiveUpdates();
  }

  async load(showLoader = true, refreshMutableData = false, stateOverride?: LiveAuctionState): Promise<void> {
    const requestSequence = ++this.dataLoadSequence;
    if (!this.auctionId) {
      this.notFound = true;
      this.loading = false;
      this.changeDetector.markForCheck();
      return;
    }
    if (showLoader) this.loading = true;
    try {
      const data = await this.auctionService.getPublicTournament(this.auctionId, refreshMutableData);
      if (requestSequence !== this.dataLoadSequence) return;
      const previousCurrentPlayer = this.currentPlayer;
      const previousHighestTeam = this.highestTeam;
      this.auction = data.auction;
      this.teams = data.teams;
      this.players = data.players;
      this.liveState = stateOverride || data.liveState;
      // Stop the result animation only after the next player's record is present
      // in the successful public tournament API response.
      if (this.resultAnimationVisible && this.resultPlayerId && this.liveState?.currentPlayerId
        && this.liveState.currentPlayerId !== this.resultPlayerId
        && this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.resultAnimationVisible = false;
        this.resultPlayerId = '';
      }
      // Keep the player/team referenced by the latest live-state document on
      // screen if a mutable-data refresh briefly returns an incomplete snapshot.
      if (this.liveState?.currentPlayerId && previousCurrentPlayer && previousCurrentPlayer.id === this.liveState.currentPlayerId
        && !this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.players = [...this.players, previousCurrentPlayer];
      }
      if (this.liveState?.highestTeamId && previousHighestTeam && previousHighestTeam.id === this.liveState.highestTeamId
        && !this.teams.some((team) => team.id === this.liveState?.highestTeamId)) {
        this.teams = [...this.teams, previousHighestTeam];
      }
      this.bids = data.bids.filter((bid) => bid.sold);
      this.refreshBidSummaries();
      if (!this.liveStateSubscription) this.lastResultEventId = this.liveState?.resultEvent?.id || '';
      this.refreshLiveReferences();
      this.lastLiveStateUpdatedAt = this.liveState?.updatedAt || this.lastLiveStateUpdatedAt;
      this.notFound = !data.auction;
      // A completed auction is a read-only snapshot. Do not keep a live
      // Firestore listener open after the final state has been received.
      if (this.publicLiveViewEnabled && this.liveState?.status !== 'completed') {
        this.startLiveUpdates();
      } else {
        this.stopLiveUpdates();
      }
    } catch {
      if (!this.auction) this.notFound = true;
    } finally {
      // A live-state snapshot can invalidate this data request while the
      // initial page load is still pending. Always release the initial loader;
      // stale responses are still prevented from overwriting newer data above.
      if (showLoader) {
        this.loading = false;
        this.changeDetector.markForCheck();
      } else if (requestSequence === this.dataLoadSequence) {
        this.changeDetector.markForCheck();
      }
    }
  }

  get publicLiveViewEnabled(): boolean {
    return this.auction?.publicLiveViewEnabled === true;
  }

  private startLiveUpdates(): void {
    if (!isPlatformBrowser(this.platformId)
      || this.liveStateSubscription
      || !this.auctionId
      || this.liveState?.status === 'completed') return;

    this.liveStateSubscription = this.auctionService.watchLiveState(this.auctionId, (state) => {
      this.zone.run(() => {
        if (!state?.updatedAt || state.updatedAt <= this.lastLiveStateUpdatedAt) return;
        this.lastLiveStateUpdatedAt = state.updatedAt;
        this.dataLoadSequence++;
        this.showResultEvent(state.resultEvent);

        // Process the final event once, then close the listener. If the
        // completion update also contains a sale/undo action, applyLiveStateUpdate
        // performs one final collection refresh before load() keeps it closed.
        if (state.status === 'completed') this.stopLiveUpdates();
        void this.applyLiveStateUpdate(state);
      });
    });
  }

  private async applyLiveStateUpdate(state: LiveAuctionState): Promise<void> {
    // Update the displayed player immediately; team/player refreshes must not
    // hold the live-state transition behind a slower public data request.
    this.liveState = state;
    this.refreshLiveReferences();
    this.changeDetector.markForCheck();
    const nextPlayerPending = !!this.resultAnimationVisible && !!this.resultPlayerId
      && !!state.currentPlayerId && state.currentPlayerId !== this.resultPlayerId;
    const needsPlayerRefresh = nextPlayerPending || (!!state.currentPlayerId
      && !this.players.some((player) => player.id === state.currentPlayerId));
    const needsTeamRefresh = !!state.highestTeamId
      && !this.teams.some((team) => team.id === state.highestTeamId);
    const needsDataRefresh = state.lastAction === 'sold'
      || state.lastAction === 'unsold'
      || state.lastAction === 'undo';

    if (needsPlayerRefresh || needsTeamRefresh || needsDataRefresh) {
      await this.load(false, true, state);
      return;
    }

    this.liveState = state;
    this.refreshLiveReferences();
    this.changeDetector.markForCheck();
  }

  private stopLiveUpdates(): void {
    this.liveStateSubscription?.();
    this.liveStateSubscription = undefined;
  }

  private showResultEvent(event?: LiveAuctionResultEvent): void {
    if (!event?.id || event.id === this.lastResultEventId) return;

    this.lastResultEventId = event.id;
    this.resultPlayerId = this.liveState?.currentPlayerId || '';
    this.resultEvent = event;
    this.resultAnimationVisible = false;


    requestAnimationFrame(() => {
      this.resultAnimationVisible = true;
      this.changeDetector.markForCheck();

    });
  }

  soldForTeam(team: Team): AuctionBid[] { return this.soldBidsByTeam.get(team.id || '') || []; }
  spentByTeam(team: Team): number { return this.spentByTeamId.get(team.id || '') || 0; }
  remainingPlayers(team: Team): number {
    return Math.max(0, Number(this.auction?.playersPerTeam || 0) - this.soldForTeam(team).length);
  }
  remainingAmount(team: Team): number {
    // Every team receives the auction's common budget. Calculate from sold
    // bids so a stale saved team balance cannot show an incorrect amount.
    return Math.max(0, Number(this.auction?.pointsPerTeam || 0) - this.spentByTeam(team));
  }
  toggleMobileTeam(teamId: string): void {
    this.expandedMobileTeamId = this.expandedMobileTeamId === teamId ? null : teamId;
  }
  getBidPhoto(bid: AuctionBid): string {
    return bid.photoUrl || this.playerPhotoById.get(bid.playerId || '') || '/cricbids-logo.png';
  }

  trackById(_index: number, item: { id?: string }): string | number {
    return item.id || _index;
  }

  private refreshBidSummaries(): void {
    this.soldBidsByTeam.clear();
    this.spentByTeamId.clear();
    this.playerPhotoById.clear();

    for (const player of this.players) {
      if (player.id && player.photo) this.playerPhotoById.set(player.id, player.photo);
    }

    for (const bid of this.bids) {
      const teamId = bid.teamId || '';
      const teamBids = this.soldBidsByTeam.get(teamId) || [];
      teamBids.push(bid);
      this.soldBidsByTeam.set(teamId, teamBids);
      this.spentByTeamId.set(teamId, (this.spentByTeamId.get(teamId) || 0) + Number(bid.bidAmount || 0));
    }

    this.unsoldPlayers = this.players.filter((player) => player.status === 'Unsold');
    this.totalSpent = this.bids.reduce((sum, bid) => sum + Number(bid.bidAmount || 0), 0);

    this.latestSales = [...this.bids]
      .sort((first, second) => (second.soldDate || '').localeCompare(first.soldDate || ''))
      .slice(0, 8);
  }

  private refreshLiveReferences(): void {
    this.currentPlayer = this.players.find((player) => player.id === this.liveState?.currentPlayerId);
    this.highestTeam = this.teams.find((team) => team.id === this.liveState?.highestTeamId);
  }

  openPreview(url: string, name = ''): void {
    this.imagePreview.open(url, name);
  }
}
