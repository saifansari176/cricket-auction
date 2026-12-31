import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AuctionSettings } from '../../../core/models/auction-settings';
import { Player } from '../../../core/models/player';
import { Team } from '../../../core/models/team';
import { AuctionService, LiveAuctionResultEvent, LiveAuctionState } from '../../../core/services/auction.service';
import { Unsubscribe } from 'firebase/firestore';

@Component({
  selector: 'app-youtube-live',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './youtube-live.component.html',
  styleUrl: './youtube-live.component.scss'
})
export class YoutubeLiveComponent implements OnInit, OnDestroy {
  auction: AuctionSettings | null = null;
  players: Player[] = [];
  teams: Team[] = [];
  liveState: LiveAuctionState | null = null;
  resultEvent: LiveAuctionResultEvent | null = null;
  resultVisible = false;
  loading = true;
  notFound = false;
  private auctionId = '';
  private subscription?: Unsubscribe;
  private lastResultEventId = '';
  private dataRefreshSequence = 0;
  private lastLiveStateUpdatedAt = '';
  private resultPlayerId = '';
  private teamRotationTimer?: ReturnType<typeof setInterval>;
  private brandingRotationTimer?: ReturnType<typeof setInterval>;
  private introTimer?: ReturnType<typeof setTimeout>;
  private pendingIntroPlayerId = '';
  introVisible = false;
  showTournamentLogo = true;
  teamPageStart = 0;

  constructor(
    private route: ActivatedRoute,
    private auctionService: AuctionService
  ) {}

  ngOnInit(): void {
    this.auctionId = this.route.snapshot.paramMap.get('auctionId') || '';
    void this.load();
  }

  ngOnDestroy(): void {
    this.subscription?.();
    if (this.teamRotationTimer) clearInterval(this.teamRotationTimer);
    if (this.brandingRotationTimer) clearInterval(this.brandingRotationTimer);
    if (this.introTimer) clearTimeout(this.introTimer);
  }

  get currentPlayer(): Player | undefined {
    return this.players.find((player) => player.id === this.liveState?.currentPlayerId);
  }

  get currentBid(): number {
    return Number(this.liveState?.currentBid || this.currentPlayer?.baseBid || 0);
  }

  formatBidAmount(amount: number): string {
    if (amount >= 100_000) return `${(amount / 100_000).toFixed(2)} lakh Pts`;
    return `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(amount)} Pts`;
  }

  get highestTeam(): Team | undefined {
    return this.teams.find((team) => team.id === this.liveState?.highestTeamId);
  }

  get visibleTeams(): Team[] {
    if (this.teams.length <= 4) return this.teams;
    return Array.from({ length: 4 }, (_, index) => this.teams[(this.teamPageStart + index) % this.teams.length]);
  }

  private async load(): Promise<void> {
    if (!this.auctionId) {
      this.notFound = true;
      this.loading = false;
      return;
    }
    try {
      const data = await this.auctionService.getPublicTournament(this.auctionId);
      this.auction = data.auction;
      this.players = data.players;
      this.teams = data.teams;
      this.startTeamRotation();
      this.startBrandingRotation();
      this.liveState = data.liveState;
      this.lastLiveStateUpdatedAt = data.liveState?.updatedAt || '';
      this.lastResultEventId = data.liveState?.resultEvent?.id || '';
      if (data.liveState?.currentPlayerId && data.liveState.lastAction !== 'bid'
        && Number(data.liveState.currentBid || 0) <= Number(this.currentPlayer?.baseBid || 0)) {
        this.startPlayerIntro(data.liveState.currentPlayerId);
      }
      this.notFound = !data.auction;
      if (data.auction?.publicLiveViewEnabled === true) {
        this.subscription = this.auctionService.watchLiveState(this.auctionId, (state) => {
          if (!state?.updatedAt || state.updatedAt <= this.lastLiveStateUpdatedAt) return;
          this.lastLiveStateUpdatedAt = state.updatedAt;
          // Capture the result against the player currently on screen before
          // applying the incoming live state for the next player.
          const previousPlayerId = this.liveState?.currentPlayerId || '';
          this.showResultEvent(state.resultEvent);
          this.liveState = state;

          if (state.lastAction === 'bid') {
            this.hidePlayerIntro();
          } else if (state.currentPlayerId && state.currentPlayerId !== previousPlayerId) {
            if (this.resultVisible) {
              this.pendingIntroPlayerId = state.currentPlayerId;
              this.hidePlayerIntro();
            } else if (Number(state.currentBid || 0) <= Number(this.players.find((player) => player.id === state.currentPlayerId)?.baseBid || 0)) {
              this.startPlayerIntro(state.currentPlayerId);
            }
          }

          const nextPlayerPending = this.resultVisible && !!this.resultPlayerId
            && !!state.currentPlayerId && state.currentPlayerId !== this.resultPlayerId;
          if (nextPlayerPending || state.lastAction === 'sold' || state.lastAction === 'unsold' || state.lastAction === 'undo') {
            void this.refreshTeamsAndPlayers();
          }
        });
      }
    } catch {
      this.notFound = true;
    } finally {
      this.loading = false;
    }
  }

  private async refreshTeamsAndPlayers(): Promise<void> {
    const requestSequence = ++this.dataRefreshSequence;
    try {
      const data = await this.auctionService.getPublicTournament(this.auctionId, true);
      if (requestSequence !== this.dataRefreshSequence) return;
      const currentPlayer = this.currentPlayer;
      const highestTeam = this.highestTeam;
      this.players = data.players;
      this.teams = data.teams;
      // Stop the result animation only after the next player's record is present
      // in the successful public tournament API response.
      if (this.resultVisible && this.resultPlayerId && this.liveState?.currentPlayerId
        && this.liveState.currentPlayerId !== this.resultPlayerId
        && this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.resultVisible = false;
        this.resultPlayerId = '';
        if (this.pendingIntroPlayerId === this.liveState.currentPlayerId) {
          const nextPlayer = this.players.find((player) => player.id === this.pendingIntroPlayerId);
          if (nextPlayer && Number(this.liveState.currentBid || 0) <= Number(nextPlayer.baseBid || 0)
            && this.liveState.lastAction !== 'bid') {
            this.startPlayerIntro(this.pendingIntroPlayerId);
          }
          this.pendingIntroPlayerId = '';
        }
      }
      // Preserve the live-state referenced records if a background refresh
      // temporarily returns an incomplete player/team collection.
      if (this.liveState?.currentPlayerId && currentPlayer && currentPlayer.id === this.liveState.currentPlayerId
        && !this.players.some((player) => player.id === this.liveState?.currentPlayerId)) {
        this.players = [...this.players, currentPlayer];
      }
      if (this.liveState?.highestTeamId && highestTeam && highestTeam.id === this.liveState.highestTeamId
        && !this.teams.some((team) => team.id === this.liveState?.highestTeamId)) {
        this.teams = [...this.teams, highestTeam];
      }
      if (this.teamPageStart >= this.teams.length) this.teamPageStart = 0;
      this.startTeamRotation();
    } catch {
      // Keep the last displayed auction state when a background refresh fails.
    }
  }

  private startPlayerIntro(playerId: string): void {
    if (!playerId) return;
    if (this.introTimer) clearTimeout(this.introTimer);
    this.pendingIntroPlayerId = '';
    this.introVisible = true;
    this.introTimer = setTimeout(() => {
      this.introVisible = false;
      this.introTimer = undefined;
    }, 5000);
  }

  private hidePlayerIntro(): void {
    if (this.introTimer) clearTimeout(this.introTimer);
    this.introTimer = undefined;
    this.introVisible = false;
  }

  private startTeamRotation(): void {
    if (this.teamRotationTimer) return;
    this.teamRotationTimer = setInterval(() => {
      if (this.teams.length > 4) {
        this.teamPageStart = (this.teamPageStart + 4) % this.teams.length;
      } else {
        this.teamPageStart = 0;
      }
    }, 7000);
  }

  private startBrandingRotation(): void {
    if (this.brandingRotationTimer || !this.auction?.logo) return;
    this.brandingRotationTimer = setInterval(() => {
      this.showTournamentLogo = !this.showTournamentLogo;
    }, 4000);
  }

  get activeBrandingLogo(): string {
    return this.showTournamentLogo && this.auction?.logo
      ? this.auction.logo
      : '/cricbids-logo.png';
  }

  get activeBrandingAlt(): string {
    return this.showTournamentLogo && this.auction?.logo
      ? (this.auction.auctionName || 'Tournament logo')
      : 'Cricbids';
  }

  private showResultEvent(event?: LiveAuctionResultEvent): void {
    if (!event?.id || event.id === this.lastResultEventId) return;
    this.lastResultEventId = event.id;
    this.resultPlayerId = this.liveState?.currentPlayerId || '';
    this.resultEvent = event;
    this.resultVisible = true;

  }
}
