import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AuctionSettings } from '../../../core/models/auction-settings';
import { AuctionBid } from '../../../core/models/bid';
import { Player } from '../../../core/models/player';
import { Team } from '../../../core/models/team';
import { AuctionService, LiveAuctionResultEvent, LiveAuctionState } from '../../../core/services/auction.service';
import { LoadingService } from '../../../core/services/loading.service';
import { Unsubscribe } from 'firebase/firestore';

@Component({
  selector: 'app-live-screen',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './live-screen.component.html',
  styleUrl: './live-screen.component.scss'
})
export class LiveScreenComponent implements OnInit, OnDestroy {
  auction: AuctionSettings | null = null;
  players: Player[] = [];
  teams: Team[] = [];
  bids: AuctionBid[] = [];
  liveState: LiveAuctionState | null = null;
  loading = true;
  notFound = false;
  updating = false;
  resultAnimation: 'sold' | 'unsold' | null = null;
  introVisible = false;
  introExiting = false;
  private introTransitionTimer?: ReturnType<typeof setTimeout>;
  private pendingIntroPlayerId = '';
  private auctionId = '';
  private liveStateSubscription?: Unsubscribe;
  private updateAnimationTimer?: ReturnType<typeof setTimeout>;
  private resultPlayerId = '';
  private lastLiveStateUpdatedAt = '';
  private lastResultEventId = '';
  private dataLoadSequence = 0;

  constructor(
    private route: ActivatedRoute,
    private auctionService: AuctionService,
    private loadingService: LoadingService
  ) {}

  ngOnInit(): void {
    this.auctionId = this.route.snapshot.paramMap.get('auctionId') || '';
    void this.load();
  }

  ngOnDestroy(): void {
    this.stopLiveUpdates();
    if (this.updateAnimationTimer) clearTimeout(this.updateAnimationTimer);
    if (this.introTransitionTimer) clearTimeout(this.introTransitionTimer);
  }

  async load(showLoader = true, refreshMutableData = false, stateOverride?: LiveAuctionState): Promise<void> {
    const requestSequence = ++this.dataLoadSequence;
    if (!this.auctionId) {
      this.notFound = true;
      this.loading = false;
      return;
    }

    if (showLoader) this.loading = true;

    try {
      const request = () => this.auctionService.getPublicTournament(this.auctionId, refreshMutableData);
      const data = showLoader
        ? await request()
        : await this.loadingService.withoutLoader(request);
      if (requestSequence !== this.dataLoadSequence) return;
      const previousCurrentPlayer = this.currentPlayer;
      const previousHighestTeam = this.highestTeam;
      this.auction = data.auction;
      this.players = data.players;
      this.teams = data.teams;
      this.bids = data.bids.filter((bid) => bid.sold);
      this.liveState = stateOverride || data.liveState;
      // Stop the result animation only after the next player's record is present
      // in the successful public tournament API response.
      if (this.resultAnimation && this.resultPlayerId && this.liveState?.currentPlayerId
        && this.liveState.currentPlayerId !== this.resultPlayerId
        && this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.resultAnimation = null;
        this.resultPlayerId = '';
        if (this.pendingIntroPlayerId === this.liveState.currentPlayerId) {
          const nextPlayer = this.players.find((player) => player.id === this.pendingIntroPlayerId);
          if (nextPlayer && Number(this.liveState.currentBid || 0) <= Number(nextPlayer.baseBid || 0)) {
            this.startPlayerIntro(this.pendingIntroPlayerId);
          }
          this.pendingIntroPlayerId = '';
        }
      }
      // A background collection refresh must not blank the authoritative player
      // while that player document is briefly absent from the refreshed snapshot.
      if (this.liveState?.currentPlayerId && previousCurrentPlayer && previousCurrentPlayer.id === this.liveState.currentPlayerId
        && !this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.players = [...this.players, previousCurrentPlayer];
      }
      if (this.liveState?.highestTeamId && previousHighestTeam && previousHighestTeam.id === this.liveState.highestTeamId
        && !this.teams.some((team) => team.id === this.liveState?.highestTeamId)) {
        this.teams = [...this.teams, previousHighestTeam];
      }
      this.lastLiveStateUpdatedAt = this.liveState?.updatedAt || this.lastLiveStateUpdatedAt;
      if (!this.liveStateSubscription) this.lastResultEventId = this.liveState?.resultEvent?.id || this.lastResultEventId;
      this.notFound = !data.auction;
      if (showLoader && this.liveState?.currentPlayerId && this.currentPlayer
        && !['bid', 'sold', 'unsold'].includes(this.liveState.lastAction || '')
        && Number(this.liveState.currentBid || 0) <= Number(this.currentPlayer.baseBid || 0)) {
        this.startPlayerIntro(this.liveState.currentPlayerId);
      }

      if (this.publicLiveViewEnabled) {
        this.startLiveUpdates();
        if (!showLoader) {
          this.playUpdateAnimation();
        }
      } else {
        this.stopLiveUpdates();
      }
    } catch {
      if (!this.auction) this.notFound = true;
    } finally {
      if (requestSequence === this.dataLoadSequence) this.loading = false;
    }
  }

  get publicLiveViewEnabled(): boolean {
    return this.auction?.publicLiveViewEnabled === true;
  }

  get availablePlayerCount(): number {
    return this.players.filter((player) => player.status === 'Available').length;
  }

  get currentPlayer(): Player | undefined {
    return this.players.find((player) => player.id === this.liveState?.currentPlayerId);
  }

  get highestTeam(): Team | undefined {
    return this.teams.find((team) => team.id === this.liveState?.highestTeamId);
  }

  get currentBid(): number {
    return Number(this.liveState?.currentBid || this.currentPlayer?.baseBid || 0);
  }

  get latestActivity(): AuctionBid[] {
    return [...this.bids]
      .sort((first, second) => (second.soldDate || '').localeCompare(first.soldDate || ''))
      .slice(0, 6);
  }

  get currentBidderName(): string {
    return this.highestTeam?.teamName || 'Waiting for a bid';
  }

  get activityAge(): string {
    return 'Just now';
  }

  private startLiveUpdates(): void {
    if (this.liveStateSubscription || !this.auctionId) return;

    this.liveStateSubscription = this.auctionService.watchLiveState(this.auctionId, (state) => {
      if (!state?.updatedAt || state.updatedAt <= this.lastLiveStateUpdatedAt) return;
      this.lastLiveStateUpdatedAt = state.updatedAt;
      this.dataLoadSequence++;
      const previousPlayerId = this.liveState?.currentPlayerId || '';
      this.showResultEvent(state.resultEvent);
      if (state.lastAction === 'bid' || state.lastAction === 'sold' || state.lastAction === 'unsold') {
        // A sold/unsold update can already contain the next player's ID.
        // Preserve that ID while the result animation is playing so the next
        // player's intro can start once their record is loaded.
        this.pendingIntroPlayerId = (state.lastAction === 'sold' || state.lastAction === 'unsold')
          && state.currentPlayerId
          && state.currentPlayerId !== previousPlayerId
          ? state.currentPlayerId
          : '';
        this.hidePlayerIntro();
      } else if (state.currentPlayerId && state.currentPlayerId !== previousPlayerId) {
        if (this.resultAnimation) {
          this.pendingIntroPlayerId = state.currentPlayerId;
          this.hidePlayerIntro();
        } else {
          this.pendingIntroPlayerId = '';
          this.startPlayerIntro(state.currentPlayerId);
        }
      }
      void this.applyLiveStateUpdate(state);
    });
  }

  /**
   * A bid only changes the small live-state document. Avoid re-reading every
   * player, team, and bid on each update; refresh the cached data only when a
   * newly selected player or team is not already known to this screen.
   */
  private async applyLiveStateUpdate(state: LiveAuctionState): Promise<void> {
    // Switch to the authoritative next player immediately. Refresh supporting
    // collections in the background so a slow read cannot delay the screen.
    this.liveState = state;
    const nextPlayerPending = !!this.resultAnimation && !!this.resultPlayerId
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
    this.playUpdateAnimation();
  }

  private startPlayerIntro(playerId: string): void {
    if (!playerId) return;
    this.pendingIntroPlayerId = '';
    if (this.introTransitionTimer) clearTimeout(this.introTransitionTimer);
    this.introExiting = false;
    this.introVisible = true;
  }

  private hidePlayerIntro(): void {
    if (!this.introVisible || this.introExiting) return;
    this.introExiting = true;
    if (this.introTransitionTimer) clearTimeout(this.introTransitionTimer);
    this.introTransitionTimer = setTimeout(() => {
      this.introVisible = false;
      this.introExiting = false;
      this.introTransitionTimer = undefined;
    }, 580);
  }

  private stopLiveUpdates(): void {
    this.liveStateSubscription?.();
    this.liveStateSubscription = undefined;
  }

  private playUpdateAnimation(): void {
    this.updating = false;
    requestAnimationFrame(() => {
      this.updating = true;
      if (this.updateAnimationTimer) clearTimeout(this.updateAnimationTimer);
      this.updateAnimationTimer = setTimeout(() => this.updating = false, 650);
    });
  }

  private showResultEvent(event?: LiveAuctionResultEvent): void {
    if (!event?.id || event.id === this.lastResultEventId) return;
    this.lastResultEventId = event.id;
    this.resultPlayerId = this.liveState?.currentPlayerId || '';
    this.playResultAnimation(event.action);
  }

  private playResultAnimation(action: 'sold' | 'unsold'): void {
    this.resultAnimation = null;
    requestAnimationFrame(() => {
      this.resultAnimation = action;

    });
  }
}
