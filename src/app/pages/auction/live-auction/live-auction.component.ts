import { CommonModule } from '@angular/common';
import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Router } from '@angular/router';

import { AuctionSettings } from '../../../core/models/auction-settings';
import { Player } from '../../../core/models/player';
import { Team } from '../../../core/models/team';
import { AuctionService, LiveAuctionResultEvent, LiveScreenAction } from '../../../core/services/auction.service';
import { MessageService } from '../../../core/services/message.service';
import { LoadingService } from '../../../core/services/loading.service';
import { PlayerService } from '../../../core/services/player.service';
import { TeamService } from '../../../core/services/team.service';
import { PlayerCategoryService } from '../../../core/services/player-category.service';
import { PlayerCategory } from '../../../core/models/player-category';

type AuctionAction = {
  type: 'sold' | 'unsold';
  playerId: string;
};

@Component({ selector: 'app-live-auction', standalone: true, imports: [CommonModule], templateUrl: './live-auction.component.html', styleUrls: ['./live-auction.component.scss'] })
export class LiveAuctionComponent implements OnInit, OnDestroy {
  @ViewChild('auctionPage') auctionPage?: ElementRef<HTMLElement>;

  auction: AuctionSettings | null = null;
  currentPlayer: Player | null = null;
  teams: Team[] = [];
  categories: PlayerCategory[] = [];
  currentBid = 0;
  highestTeam: Team | null = null;
  loading = false;
  bidHistory: { team: Team; bid: number }[] = [];
  actionHistory: AuctionAction[] = [];
  isFullscreen = false;
  showUnsoldAnimation = false;
  showSoldAnimation = false;
  soldToTeamName = '';
  actionInProgress = false;
  private lastResultEvent: LiveAuctionResultEvent | undefined;
  private resultEventSequence = 0;

  constructor(
    private playerService: PlayerService,
    private teamService: TeamService,
    private auctionService: AuctionService,
    private message: MessageService,
    private loadingService: LoadingService,
    private categoryService: PlayerCategoryService,
    private router: Router
  ) {}

  async ngOnInit(): Promise<void> {
    document.addEventListener('fullscreenchange', this.syncFullscreenState);

    this.loading = true;
    try {
      this.auction = await this.auctionService.get();
      const auctionId = this.auction?.activeAuctionId || this.auction?.id;
      const selectedPlayer = this.auctionService.selectedPlayer$.value;
      const [categories, teams, selectedPlayerRecord, availablePlayers] = await Promise.all([
        this.categoryService.getCategories(auctionId),
        this.teamService.getTeams(auctionId),
        selectedPlayer?.id ? this.playerService.getPlayerById(selectedPlayer.id) : Promise.resolve(null),
        selectedPlayer?.id ? Promise.resolve([] as Player[]) : this.playerService.getAvailablePlayers()
      ]);
      this.categories = categories;
      this.teams = teams;
      if (selectedPlayer?.id) {
        if (selectedPlayerRecord) {
          await this.setCurrentPlayer(selectedPlayerRecord);
          this.auctionService.clearSelectedPlayer();
        } else {
          await this.loadNextPlayer();
        }
      } else {
        await this.loadNextPlayer('load', availablePlayers);
      }
    } finally {
      this.loading = false;
    }
  }

  ngOnDestroy(): void {
    document.removeEventListener('fullscreenchange', this.syncFullscreenState);
  }

  async loadTeams(): Promise<void> {
    this.teams = await this.teamService.getTeams();
  }

  async loadNextPlayer(action: LiveScreenAction = 'load', initialAvailablePlayers?: Player[]): Promise<void> {
    const categoryId = this.auctionService.selectedCategoryId$.value;
    const isCategoryAuction = this.auctionService.auctionScope$.value === 'category';
    const allAvailablePlayers = initialAvailablePlayers ?? await this.playerService.getAvailablePlayers();
    const availablePlayers = isCategoryAuction
      ? allAvailablePlayers.filter((player) => categoryId ? player.categoryId === categoryId : !player.categoryId)
      : allAvailablePlayers;
    if (availablePlayers.length > 0) {
      await this.setCurrentPlayer(availablePlayers[0], action);
      return;
    }

    const unsoldPlayers = (await this.playerService.getPlayers()).filter((player) =>
      player.status === 'Unsold' && (!isCategoryAuction || (categoryId ? player.categoryId === categoryId : !player.categoryId))
    );
    const shouldBringBackUnsold = unsoldPlayers.length > 0
      && await this.message.confirm(
        `All available players are sold.\n\nDo you want to bring back ${unsoldPlayers.length} unsold players?`,
        'Bring Back Unsold Players',
        'Bring Back'
      );

    if (shouldBringBackUnsold) {
      const restoredPlayers = await Promise.all(
        unsoldPlayers.filter((player) => !!player.id).map((player) => this.playerService.markAvailable(player.id!))
      );
      if (restoredPlayers.some((player) => !player)) {
        this.message.error('Some unsold players could not be returned. Please refresh the player list and try again.');
        return;
      }
      await this.loadNextPlayer(action);
      return;
    }

    this.currentPlayer = null;
    this.currentBid = 0;
    this.highestTeam = null;
    this.bidHistory = [];
    await this.publishLiveState(action);
  }

  get nextBid(): number {
    if (!this.auction || !this.currentPlayer) return 0;

    // The opening bidder starts at base price; the final increment is capped at the category maximum.
    const proposedBid = this.highestTeam
      ? this.currentBid + this.currentPlayerBidIncrease
      : this.currentBid;
    return this.currentPlayerMaximumBid > 0
      ? Math.min(proposedBid, this.currentPlayerMaximumBid)
      : proposedBid;
  }

  get currentPlayerMaximumBid(): number {
    const category = this.categories.find((item) => item.id === this.currentPlayer?.categoryId);
    return Math.max(0, Number(category?.maximumBid ?? this.auction?.maximumBid ?? 0));
  }

  get currentPlayerBidIncrease(): number {
    const playerIncrement = Number(this.currentPlayer?.bidIncreaseBy ?? 0);
    if (playerIncrement > 0) return playerIncrement;

    const categoryIncrement = Number(this.categories.find((category) => category.id === this.currentPlayer?.categoryId)?.bidIncreaseBy ?? 0);
    return categoryIncrement > 0 ? categoryIncrement : Number(this.auction?.bidIncreaseBy ?? 0);
  }

  get desktopTeamColumns(): number {
    return Math.max(1, Math.ceil(this.teams.length / 2));
  }

  canBid(team: Team): boolean {
    if (!this.auction || !this.currentPlayer || !team.id) return false;
    if (Number(team.playersBought || 0) >= Number(this.auction.playersPerTeam || 0)) return false;
    if (this.highestTeam && this.currentPlayerMaximumBid > 0
      && this.currentBid >= this.currentPlayerMaximumBid) return false;

    return this.nextBid <= this.getMaxAllowedBid(team);
  }

  async bid(team: Team): Promise<void> {
    if (!this.canBid(team)) return;
    if (this.highestTeam) this.bidHistory.push({ team: this.highestTeam, bid: this.currentBid });
    this.currentBid = this.nextBid;
    this.highestTeam = team;
    await this.publishLiveState('bid');
  }

  async undoLastBid(): Promise<void> {
    if (this.actionInProgress) return;
    this.actionInProgress = true;
    try {
    const lastBid = this.bidHistory.pop();
    if (lastBid) {
      this.currentBid = lastBid.bid;
      this.highestTeam = lastBid.team;
      await this.publishLiveState('undo');
      return;
    }

    if (this.highestTeam) {
      this.currentBid = Number(this.currentPlayer?.baseBid || 0);
      this.highestTeam = null;
      await this.publishLiveState('undo');
      return;
    }

    const lastAction = this.actionHistory[this.actionHistory.length - 1];

    if (lastAction?.type === 'unsold') {
      const restoredPlayer = await this.playerService.markAvailable(lastAction.playerId);

      if (!restoredPlayer) {
        this.message.error('The unsold player could not be returned to the auction.');
        return;
      }

      this.actionHistory.pop();
      await this.setCurrentPlayer(restoredPlayer, 'undo');
      this.message.success(`${this.playerName} has been returned to the auction.`, 'Unsold Undone');
      return;
    }

    const lastSoldBid = lastAction?.type === 'sold'
      ? (await this.auctionService.getSoldPlayers())
          .filter((bid) => bid.playerId === lastAction.playerId)
          .sort((a, b) => Date.parse(b.soldDate) - Date.parse(a.soldDate))[0]
      : (await this.auctionService.getSoldPlayers())
          .sort((a, b) => Date.parse(b.soldDate) - Date.parse(a.soldDate))[0];

    if (!lastSoldBid?.id) {
      this.message.info('There is no completed sale to undo.');
      return;
    }

    const confirmed = await this.message.confirm(
      `Undo the sale of ${lastSoldBid.playerName}? The player will be returned to the auction.`,
      'Undo Last Sale',
      'Undo Sale'
    );

    if (!confirmed) {
      return;
    }

    await this.auctionService.undoBid(lastSoldBid.id);
    const restoredPlayer = await this.playerService.getPlayerById(lastSoldBid.playerId);

    if (!restoredPlayer) {
      this.message.error('The sale was undone, but the player could not be refreshed.');
      return;
    }
    await this.loadTeams();
    if (lastAction?.type === 'sold') {
      this.actionHistory.pop();
    }
    await this.setCurrentPlayer(restoredPlayer, 'undo');
    this.message.success(`${this.playerName} has been returned to the auction.`, 'Sale Undone');
    } finally {
      this.actionInProgress = false;
    }
  }

  async sold(): Promise<void> {
    if (this.actionInProgress) return;
    if (!this.currentPlayer || !this.highestTeam || !this.currentPlayer.id || !this.highestTeam.id) {
      this.message.warning('Select a team and place a bid before marking this player as sold.');
      return;
    }
    this.actionInProgress = true;
    const soldPlayer = this.currentPlayer;
    const soldTeam = this.highestTeam;
    const soldBid = this.currentBid;
    const soldPlayerId = soldPlayer.id!;
    const soldTeamId = soldTeam.id!;

    try {
      await this.loadingService.withoutLoader(async () => {
        await this.auctionService.sellPlayer(soldPlayerId, soldTeamId, soldBid);
        this.soldToTeamName = soldTeam.teamName;
        this.showSoldAnimation = true;
        this.updateSoldTeamOnScreen(soldTeamId, soldBid);
        this.actionHistory.push({ type: 'sold', playerId: soldPlayerId });
        this.lastResultEvent = this.createResultEvent('sold', soldBid, soldTeam.teamName);
        try {
          // Publish the result while the sold player is still current so every
          // connected screen can animate the same player before the next one loads.
          await this.publishLiveState('sold');
          // Keep the result animation visible while the next-player request is
          // in flight. Advance only after the API returns the next candidates.
          const [nextPlayers] = await Promise.all([
            this.playerService.getAvailablePlayers(),
            this.loadTeams()
          ]);
          await this.loadNextPlayer('sold', nextPlayers);
        } catch (error) {
          console.error('Sale recorded, but the live auction could not advance.', error);
          this.message.error('Player was sold, but the next player could not be loaded. Refresh the page to continue.');
          return;
        }

        const shouldReturnToDashboard = this.auctionService.shouldReturnToDashboardAfterSale();
        this.auctionService.clearReturnToDashboardAfterSale();

        if (shouldReturnToDashboard) {
          this.router.navigate(['/dashboard'], { queryParams: { list: 'available' } });
        }
      });
    } catch (error) {
      console.error('Unable to record the player sale.', error);
      this.message.error(error instanceof Error ? error.message : 'Unable to record the sale. Please try again.');
    } finally {
      this.showSoldAnimation = false;
      this.actionInProgress = false;
    }
  }

  async unsold(): Promise<void> {
    if (this.actionInProgress) return;
    if (!this.currentPlayer?.id) return;
    this.actionInProgress = true;
    this.showUnsoldAnimation = true;
    const unsoldPlayerId = this.currentPlayer.id;

    try {
      await this.loadingService.withoutLoader(async () => {
        const updatedPlayer = await this.playerService.markUnsold(unsoldPlayerId);
        if (!updatedPlayer) throw new Error('This player could not be marked unsold.');
        this.actionHistory.push({ type: 'unsold', playerId: unsoldPlayerId });
        this.lastResultEvent = this.createResultEvent('unsold', this.currentBid, '');
        // Keep the unsold player on every screen until its result animation ends.
        await this.publishLiveState('unsold');
        // Keep the result animation visible until the next-player API responds.
        const nextPlayers = await this.playerService.getAvailablePlayers();
        await this.loadNextPlayer('unsold', nextPlayers);
      });
    } catch (error) {
      console.error('Unable to mark the player unsold.', error);
      this.message.error(error instanceof Error ? error.message : 'Unable to mark the player unsold. Please try again.');
    } finally {
      this.showUnsoldAnimation = false;
      this.actionInProgress = false;
    }
  }

  async nextPlayer(): Promise<void> {
    if (this.actionInProgress) return;
    this.actionInProgress = true;
    try {
      await this.loadNextPlayer();
    } finally {
      this.actionInProgress = false;
    }
  }
  isHighestBidder(team: Team): boolean { return this.highestTeam?.id === team.id; }
  get playerName(): string { return this.currentPlayer ? `${this.currentPlayer.firstName} ${this.currentPlayer.lastName}` : ''; }
  trackByTeam(_index: number, team: Team): string | undefined { return team.id; }

  async toggleFullscreen(): Promise<void> {
    const page = this.auctionPage?.nativeElement;

    try {
      if (!document.fullscreenElement && page?.requestFullscreen) {
        await page.requestFullscreen();
        this.isFullscreen = true;
        return;
      }

      if (document.fullscreenElement) {
        await document.exitFullscreen();
        this.isFullscreen = false;
        return;
      }
    } catch {
      // Fall back to a fixed full-window auction view if the browser blocks fullscreen.
    }

    this.isFullscreen = !this.isFullscreen;
  }

  private async setCurrentPlayer(player: Player, action: LiveScreenAction = 'load'): Promise<void> {
    this.currentPlayer = player;
    this.currentBid = Number(player.baseBid || 0);
    this.highestTeam = null;
    this.bidHistory = [];
    await this.publishLiveState(action);
  }

  private publishLiveState(action: LiveScreenAction = 'load'): Promise<void> {
    if (!this.auction?.activeAuctionId && !this.auction?.id) return Promise.resolve();
    return this.auctionService.saveLiveState({
      currentPlayerId: this.currentPlayer?.id || '',
      currentBid: this.currentBid,
      highestTeamId: this.highestTeam?.id || '',
      ...(this.lastResultEvent ? { resultEvent: this.lastResultEvent } : {}),
      status: this.currentPlayer ? 'live' : 'completed',
      lastAction: action
    }, this.auction.activeAuctionId || this.auction.id);
  }

  private createResultEvent(action: 'sold' | 'unsold', bidAmount: number, teamName: string): LiveAuctionResultEvent {
    const eventNumber = ++this.resultEventSequence;
    return {
      id: `${Date.now().toString(36)}-${eventNumber.toString(36)}`,
      action,
      playerName: this.playerName,
      playerPhoto: this.currentPlayer?.photo || '',
      teamName,
      bidAmount
    };
  }

  private getMaxAllowedBid(team: Team): number {
    const playersPerTeam = Number(this.auction?.playersPerTeam || 0);
    const playersBought = Number(team.playersBought || 0);
    const remainingPoints = Number(team.remainingPoints || 0);
    const reservePrice = Number(this.auction?.basePlayerPrice || 0);
    const remainingSlotsAfterThisPlayer = Math.max(0, playersPerTeam - (playersBought + 1));
    const reserveAmount = remainingSlotsAfterThisPlayer * reservePrice;

    return remainingPoints - reserveAmount;
  }

  private updateSoldTeamOnScreen(teamId: string, bidAmount: number): void {
    this.teams = this.teams.map((team) => {
      if (team.id !== teamId) return team;

      return {
        ...team,
        remainingPoints: Number(team.remainingPoints || 0) - bidAmount,
        playersBought: Number(team.playersBought || 0) + 1
      };
    });
  }

  private syncFullscreenState = (): void => {
    this.isFullscreen = document.fullscreenElement === this.auctionPage?.nativeElement;
  };
}
