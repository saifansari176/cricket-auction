import { CommonModule } from '@angular/common';
import { Component, Inject, OnDestroy, OnInit, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { AuctionSettings } from '../../core/models/auction-settings';
import { AuctionService } from '../../core/services/auction.service';
import { AuthService } from '../../core/services/auth.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './home.component.html',
  styleUrl: './home.component.scss'
})
export class HomeComponent implements OnInit, OnDestroy {
  readonly promoBanners = [
    { theme: 'promo-player', eyebrow: 'PLAYER AUCTION PLATFORM', title: 'Every Player. Every Auction.', description: 'Build your player pool, organise categories and manage registrations in one place.', tagline: 'ONE PLATFORM. ENDLESS POSSIBILITIES.', symbol: 'P' },
    { theme: 'promo-live', eyebrow: 'LIVE BIDDING EXPERIENCE', title: 'Make Every Bid Count.', description: 'Run organised live auctions with a smooth bidding experience for every team.', tagline: 'YOUR AUCTION. LIVE AND IN CONTROL.', symbol: 'LIVE' },
    { theme: 'promo-team', eyebrow: 'SMART TEAM MANAGEMENT', title: 'Build Your Winning Team.', description: 'Manage teams, owners and player selections from one simple workspace.', tagline: 'PLAN SMART. BUILD STRONG.', symbol: 'XI' }
  ];
  activeBannerIndex = 0;
  private bannerTimer?: ReturnType<typeof setInterval>;
  private bannerTouchStartX = 0;
  auctions: AuctionSettings[] = [];
  isAdmin = false;

  get displayedAuctions(): AuctionSettings[] {
    if (!this.isAdmin) {
      return this.auctions.slice(0, 2);
    }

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
      .slice(0, 2);
  }

  constructor(
    private auctionService: AuctionService,
    private authService: AuthService,
    private router: Router,
    @Inject(PLATFORM_ID) private platformId: object
  ) { }

  async ngOnInit(): Promise<void> {
    if (isPlatformBrowser(this.platformId)) {
      this.bannerTimer = setInterval(() => this.showNextPromoBanner(), 5000);
    }
    try {
      const user = await this.authService.waitForUser();
      this.isAdmin = this.authService.isAdmin(user);
      this.auctions = await this.auctionService.getAuctions();
    } catch (error) {
      console.error('Unable to load upcoming auctions on the home page.', error);
    }
  }

  ngOnDestroy(): void {
    if (this.bannerTimer) {
      clearInterval(this.bannerTimer);
    }
  }

  selectPromoBanner(index: number): void {
    this.activeBannerIndex = index;
    this.restartPromoTimer();
  }

  onBannerTouchStart(event: TouchEvent): void {
    this.bannerTouchStartX = event.changedTouches[0]?.clientX ?? 0;
  }

  onBannerTouchEnd(event: TouchEvent): void {
    const endX = event.changedTouches[0]?.clientX ?? this.bannerTouchStartX;
    const deltaX = endX - this.bannerTouchStartX;
    if (Math.abs(deltaX) < 40) return;
    if (deltaX < 0) this.showNextPromoBanner();
    else this.showPreviousPromoBanner();
    this.restartPromoTimer();
  }

  private showNextPromoBanner(): void {
    this.activeBannerIndex = (this.activeBannerIndex + 1) % this.promoBanners.length;
  }

  private showPreviousPromoBanner(): void {
    this.activeBannerIndex = (this.activeBannerIndex - 1 + this.promoBanners.length) % this.promoBanners.length;
  }

  private restartPromoTimer(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    if (this.bannerTimer) clearInterval(this.bannerTimer);
    this.bannerTimer = setInterval(() => this.showNextPromoBanner(), 5000);
  }

  goToLiveAuction(): void {
    this.auctionService.startCombinedAuction();
    void this.router.navigate(['/auction']);
  }
}
