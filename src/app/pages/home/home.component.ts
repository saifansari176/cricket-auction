import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuctionSettings } from '../../core/models/auction-settings';
import { Player } from '../../core/models/player';
import { AuctionService } from '../../core/services/auction.service';
import { AuthService } from '../../core/services/auth.service';
import { PlayerService } from '../../core/services/player.service';
import { PlayerCategoryService } from '../../core/services/player-category.service';
import { PlayerCategory } from '../../core/models/player-category';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './home.component.html',
  styleUrl: './home.component.scss'
})
export class HomeComponent implements OnInit, OnDestroy {
  readonly currentYear = new Date().getFullYear();
  auctions: AuctionSettings[] = [];
  players: Player[] = [];
  categories: PlayerCategory[] = [];
  isAdmin = false;
  selectedAuction: AuctionSettings | null = null;
  userName = 'Cricbids User';
  userContact = '';
  activeSlide = 0;
  showShareLinks = false;
  private carouselTimer: ReturnType<typeof setInterval> | null = null;

  readonly carouselSlides = [
    { image: '/cricbids-carousel/public-watch-desktop.png', alt: 'Watch the live auction', route: '/coming-auctions' },
    { image: '/cricbids-carousel/player-registration-desktop.png', alt: 'Player registration', route: '/player-registration' },
    { image: '/cricbids-carousel/live-screen-desktop.png', alt: 'Live auction screen', route: '/auction' },
    { image: '/cricbids-carousel/live-overlay-desktop.png', alt: 'YouTube live auction overlay', route: '/auction-settings' }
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
    private playerService: PlayerService,
    private categoryService: PlayerCategoryService,
    private router: Router
  ) { }

  async ngOnInit(): Promise<void> {
    this.carouselTimer = setInterval(() => {
      this.activeSlide = (this.activeSlide + 1) % this.carouselSlides.length;
    }, 5000);
    try {
      const user = await this.authService.waitForUser();
      this.isAdmin = this.authService.isAdmin(user);
      this.userName = user?.displayName || user?.email?.split('@')[0] || 'Cricbids User';
      this.userContact = user?.email || '';
      const [selectedAuction, auctions, players, categories] = await Promise.all([
        this.auctionService.get(),
        this.auctionService.getAuctions(),
        this.playerService.getPlayers(),
        this.categoryService.getCategories()
      ]);
      this.selectedAuction = selectedAuction;
      this.auctions = auctions;
      this.players = players;
      this.categories = categories;
    } catch (error) {
      console.error('Unable to load Cricbids home page data.', error);
    }
  }

  ngOnDestroy(): void {
    if (this.carouselTimer) clearInterval(this.carouselTimer);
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
