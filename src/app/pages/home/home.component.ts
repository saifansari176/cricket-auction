import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuctionSettings } from '../../core/models/auction-settings';
import { Player } from '../../core/models/player';
import { AuctionService } from '../../core/services/auction.service';
import { AuthService } from '../../core/services/auth.service';
import { PlayerCategoryService } from '../../core/services/player-category.service';
import { PlayerCategory } from '../../core/models/player-category';
import { Team } from '../../core/models/team';
import { TeamService } from '../../core/services/team.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './home.component.html',
  styleUrls: ['./home.component.scss', './home-desktop.component.scss']
})
export class HomeComponent implements OnInit, OnDestroy {
  readonly currentYear = new Date().getFullYear();
  auctions: AuctionSettings[] = [];
  players: Player[] = [];
  categories: PlayerCategory[] = [];
  teams: Team[] = [];
  isAdmin = false;
  selectedAuction: AuctionSettings | null = null;
  userName = 'Cricbids User';
  userContact = '';
  activeSlide = 0;
  desktopActiveSlide = 0;
  showShareLinks = false;
  registrationToggleSaving = false;
  private carouselTimer: ReturnType<typeof setInterval> | null = null;

  readonly carouselSlides = [
    { image: '/cricbids-carousel/public-watch-desktop.png', alt: 'Watch the live auction', route: '/coming-auctions' },
    { image: '/cricbids-carousel/player-registration-desktop.png', alt: 'Player registration', route: '/player-registration' },
    { image: '/cricbids-carousel/live-screen-desktop.png', alt: 'Live auction screen', route: '/auction' },
    { image: '/cricbids-carousel/live-overlay-desktop.png', alt: 'YouTube live auction overlay', route: '/auction-settings' }
  ];

  readonly desktopCarouselSlides = [
    { image: '/cricbids-carousel/anywhere.PNG', alt: 'Run your player auction anywhere', route: '/auction-settings' },
    { image: '/cricbids-carousel/auction-live.PNG', alt: 'Professional live player auction', route: '/auction' },
    { image: '/cricbids-carousel/bid-confidence.PNG', alt: 'Confident and transparent player bidding', route: '/auction' },
    { image: '/cricbids-carousel/build-team.PNG', alt: 'Build your winning team', route: '/teams' },
    { image: '/cricbids-carousel/every-bid.PNG', alt: 'Every bid matters in the auction', route: '/auction' },
    { image: '/cricbids-carousel/meets-value.PNG', alt: 'Find the value in every player', route: '/players' },
    { image: '/cricbids-carousel/ready-register.PNG', alt: 'Get players ready to register', route: '/player-registration' },
    { image: '/cricbids-carousel/your-players.PNG', alt: 'Your players, your auction', route: '/players' }
  ];

  get displayedAuctions(): AuctionSettings[] {
    if (!this.isAdmin) return this.auctions.slice(0, 3);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0')
    ].join('-');

    return this.auctions
      .filter(auction => (auction.auctionDate || '').slice(0, 10) >= todayKey)
      .sort((a, b) => a.auctionDate.localeCompare(b.auctionDate))
      .slice(0, 3);
  }

  get requiredPlayerCount(): number {
    const playersPerTeam = Math.max(0, Number(this.selectedAuction?.playersPerTeam) || 0);
    return this.teams.length * playersPerTeam;
  }

  get readinessItems(): Array<{ title: string; detail: string; route: string; ready: boolean; required: boolean }> {
    const hasAuction = !!(this.selectedAuction?.activeAuctionId || this.selectedAuction?.id);
    return [
      {
        title: 'Teams',
        detail: hasAuction ? `${this.teams.length} teams added` : 'Select an auction to view setup',
        route: '/teams',
        ready: hasAuction && this.teams.length > 0,
        required: true
      },
      {
        title: 'Players',
        detail: hasAuction
          ? `${this.players.length} / ${this.requiredPlayerCount} players added · ${Math.max(0, this.requiredPlayerCount - this.players.length)} needed`
          : 'Select an auction to view setup',
        route: '/players',
        ready: hasAuction && this.teams.length > 0 && this.requiredPlayerCount > 0 && this.players.length >= this.requiredPlayerCount,
        required: true
      },
      {
        title: 'Categories',
        detail: hasAuction ? `${this.categories.length} categories configured` : 'Select an auction to view setup',
        route: '/auction/categories',
        ready: hasAuction && this.categories.length > 0,
        required: true
      },
      {
        title: 'Player Registration',
        detail: hasAuction
          ? (this.selectedAuction?.registrationLinkEnabled ? 'Registration link is active' : 'Enable online player registration if needed')
          : 'Select an auction to configure registration',
        route: '/auction-settings',
        ready: this.selectedAuction?.registrationLinkEnabled === true,
        required: false
      }
    ];
  }

  get readySetupCount(): number {
    return this.readinessItems.filter(item => item.required && item.ready).length;
  }

  get requiredSetupCount(): number {
    return this.readinessItems.filter(item => item.required).length;
  }

  get readinessProgressPercent(): number {
    return this.requiredSetupCount
      ? Math.round((this.readySetupCount / this.requiredSetupCount) * 100)
      : 0;
  }

  get availableCount(): number {
    return this.players.filter(player => this.isStatus(player, 'Available')).length;
  }

  get soldCount(): number {
    return this.players.filter(player => this.isStatus(player, 'Sold')).length;
  }

  get unsoldCount(): number {
    return this.players.filter(player => this.isStatus(player, 'Unsold')).length;
  }

  constructor(
    private auctionService: AuctionService,
    private authService: AuthService,
    private categoryService: PlayerCategoryService,
    private teamService: TeamService,
    private router: Router
  ) { }

  async ngOnInit(): Promise<void> {
    this.carouselTimer = setInterval(() => {
      this.activeSlide = (this.activeSlide + 1) % this.carouselSlides.length;
      this.desktopActiveSlide = (this.desktopActiveSlide + 1) % this.desktopCarouselSlides.length;
    }, 5000);
    try {
      const user = await this.authService.waitForUser();
      this.isAdmin = this.authService.isAdmin(user);
      this.userName = user?.displayName || user?.email?.split('@')[0] || 'Cricbids User';
      this.userContact = user?.email || '';
      const [selectedAuction, auctions] = await Promise.all([
        this.auctionService.get(),
        this.auctionService.getAuctions()
      ]);
      this.auctions = auctions;

      const activeAuctionId = selectedAuction?.activeAuctionId
        || selectedAuction?.id
        || await this.auctionService.getActiveAuctionId();
      this.selectedAuction = selectedAuction || (activeAuctionId
        ? await this.auctionService.getAuctionById(activeAuctionId)
        : null);

      if (activeAuctionId) {
        const [players, categories, teams] = await Promise.all([
          this.auctionService.getPlayersForAuction(activeAuctionId),
          this.categoryService.getCategories(activeAuctionId),
          this.teamService.getTeams(activeAuctionId)
        ]);
        this.players = players;
        this.categories = categories;
        this.teams = teams;
      } else {
        this.players = [];
        this.categories = [];
        this.teams = [];
      }
    } catch (error) {
      console.error('Unable to load Cricbids home page data.', error);
    }
  }

  ngOnDestroy(): void {
    if (this.carouselTimer) clearInterval(this.carouselTimer);
  }

  async toggleRegistrationLink(): Promise<void> {
    const auctionId = this.selectedAuction?.id;
    if (!auctionId || this.registrationToggleSaving) return;

    const enabled = this.selectedAuction?.registrationLinkEnabled !== true;
    this.registrationToggleSaving = true;
    try {
      await this.auctionService.setRegistrationLinkEnabled(auctionId, enabled);
      this.selectedAuction = { ...this.selectedAuction!, registrationLinkEnabled: enabled };
    } catch (error) {
      console.error('Unable to update player registration setting.', error);
    } finally {
      this.registrationToggleSaving = false;
    }
  }

  openShareLinks(): void {
    if (this.selectedAuction?.id) this.showShareLinks = true;
  }

  closeShareLinks(): void {
    this.showShareLinks = false;
  }

  async copyShareLink(kind: 'player-registration' | 'watch' | 'live-screen' | 'auction-overlay'): Promise<void> {
    const auctionId = this.selectedAuction?.id;
    if (!auctionId) return;
    const path = kind === 'player-registration'
      ? `/player-registration?auctionId=${encodeURIComponent(auctionId)}`
      : `/${kind}/${encodeURIComponent(auctionId)}`;
    const link = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(link);
      this.showShareLinks = false;
    } catch (error) {
      console.error('Unable to copy auction share link.', error);
    }
  }

  goToLiveAuction(): void {
    this.auctionService.startCombinedAuction();
    void this.router.navigate(['/auction']);
  }

  private isStatus(player: Player, status: string): boolean {
    return String(player.status || '').trim().toLowerCase() === status.toLowerCase();
  }
}
