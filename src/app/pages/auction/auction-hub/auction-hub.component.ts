import { CommonModule } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuctionSettings } from '../../../core/models/auction-settings';
import { Player } from '../../../core/models/player';
import { Team } from '../../../core/models/team';
import { PlayerCategory } from '../../../core/models/player-category';
import { AuctionService } from '../../../core/services/auction.service';
import { PlayerService } from '../../../core/services/player.service';
import { TeamService } from '../../../core/services/team.service';
import { PlayerCategoryService } from '../../../core/services/player-category.service';

@Component({
  selector: 'app-auction-hub',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './auction-hub.component.html',
  styleUrl: './auction-hub.component.scss'
})
export class AuctionHubComponent implements OnInit {
  auction: AuctionSettings | null = null;
  players: Player[] = [];
  teams: Team[] = [];
  categories: PlayerCategory[] = [];
  loading = true;
  loadError = false;

  constructor(
    private auctionService: AuctionService,
    private playerService: PlayerService,
    private teamService: TeamService,
    private categoryService: PlayerCategoryService,
    private router: Router
  ) {}

  async ngOnInit(): Promise<void> {
    await this.loadHub();
  }

  async loadHub(): Promise<void> {
    this.loading = true;
    this.loadError = false;
    try {
      const [auction, players, teams, categories] = await Promise.all([
        this.auctionService.get(),
        this.playerService.getPlayers(),
        this.teamService.getTeams(),
        this.categoryService.getCategories()
      ]);
      this.auction = auction;
      this.players = players;
      this.teams = teams;
      this.categories = categories;
    } catch (error) {
      console.error('Unable to load Auction Hub:', error);
      this.loadError = true;
    } finally {
      this.loading = false;
    }
  }

  get availablePlayers(): number {
    return this.players.filter(player => player.status === 'Available').length;
  }

  get soldPlayers(): number {
    return this.players.filter(player => player.status === 'Sold').length;
  }

  get setupItemsReady(): number {
    return [
      this.players.length > 0,
      this.teams.length > 0,
      this.categories.length > 0
    ].filter(Boolean).length;
  }

  startLiveAuction(): void {
    this.auctionService.startCombinedAuction();
    void this.router.navigate(['/auction']);
  }
}
