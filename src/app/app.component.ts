import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, Inject, OnDestroy, PLATFORM_ID } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { Subscription, distinctUntilChanged, filter, map } from 'rxjs';
import { HeaderComponent } from './layout/header/header.component';
import { MessageModalComponent } from './shared/message-modal/message-modal.component';
import { AppLoaderComponent } from './shared/app-loader/app-loader.component';
import { ImagePreviewComponent } from './shared/image-preview/image-preview.component';
import { AnalyticsService } from './core/services/analytics.service';
import { SeoService } from './core/services/seo.service';
import { AuthService } from './core/services/auth.service';
import { AuctionService } from './core/services/auction.service';
import { PlayerService } from './core/services/player.service';
import { PlayerStoreService } from './core/services/player-store.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule,
 RouterOutlet,
 RouterLink,
 HeaderComponent,
 MessageModalComponent,
 AppLoaderComponent,
 ImagePreviewComponent
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent implements OnDestroy {
  title = 'cricket-auction';
  readonly currentYear = new Date().getFullYear();
  private readonly navigationSubscription: Subscription;
  private readonly dataPreloadSubscriptions = new Subscription();
  private hiddenAt = 0;
  private readonly resumeReloadDelay = 2 * 60 * 1000;
  private landingNavigationSequence = 0;
  private initialNavigationComplete = false;
  initialPageReady = false;

  constructor(
    private router: Router,
    private analytics: AnalyticsService,
    private seo: SeoService,
    private authService: AuthService,
    private auctionService: AuctionService,
    private playerService: PlayerService,
    private playerStore: PlayerStoreService,
    @Inject(PLATFORM_ID) private platformId: object
  ) {
    this.navigationSubscription = this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe((event) => {
        this.initialNavigationComplete = true;
        this.finishInitialLoad();
        const landingNavigationSequence = ++this.landingNavigationSequence;
        if (event.urlAfterRedirects.split('?')[0] === '/') {
          void this.redirectSignedInLanding(landingNavigationSequence);
        }
        this.seo.updateForUrl(event.urlAfterRedirects);
        this.analytics.trackPageView(event.urlAfterRedirects);
        if (isPlatformBrowser(this.platformId)) {
          this.updateTelecastCanvas(event.urlAfterRedirects);
        }
      });

    if (isPlatformBrowser(this.platformId)) {
      this.initialNavigationComplete = this.router.navigated;
        if (this.initialNavigationComplete) {
          this.finishInitialLoad();
          this.updateTelecastCanvas(this.router.url);
        }
      this.startPlayerPreload();
      window.addEventListener('pageshow', this.onPageShow);
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  ngOnDestroy(): void {
    this.navigationSubscription.unsubscribe();
    this.dataPreloadSubscriptions.unsubscribe();
    if (isPlatformBrowser(this.platformId)) {
      window.removeEventListener('pageshow', this.onPageShow);
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  /**
   * Warm the shared player cache after authentication and whenever the user
   * selects a different auction. Route components then reuse the same result.
   */
  private startPlayerPreload(): void {
    this.dataPreloadSubscriptions.add(
      this.authService.currentUser$
        .pipe(map((user) => user?.uid || ''), distinctUntilChanged())
        .subscribe(() => this.playerStore.clear())
    );

    this.dataPreloadSubscriptions.add(
      this.authService.currentUser$
        .pipe(
          map((user) => user?.uid || ''),
          distinctUntilChanged(),
          filter(Boolean)
        )
        .subscribe(() => {
          if (!this.isPublicRoute()) this.preloadPlayers();
        })
    );

    this.dataPreloadSubscriptions.add(
      this.auctionService.activeAuction$
        .pipe(
          map((auction) => auction?.activeAuctionId || auction?.id || ''),
          distinctUntilChanged(),
          filter(Boolean)
        )
        .subscribe(() => {
          if (this.authService.currentUser$.value && !this.isPublicRoute()) {
            this.preloadPlayers();
          }
        })
    );

    // Start preloading only after navigation enters the authenticated app.
    this.dataPreloadSubscriptions.add(
      this.router.events
        .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
        .subscribe((event) => {
          if (!this.isPublicRoute(event.urlAfterRedirects) && this.authService.currentUser$.value) {
            this.preloadPlayers();
          }
        })
    );
  }

  private isPublicRoute(url = this.router.url): boolean {
    const path = url.split('?')[0].split('#')[0];
    return [
      '/', '/login', '/player-registration', '/player-list', '/watch',
      '/live-screen', '/youtube-live', '/auction-overlay', '/cricket-auction-software', '/how-it-works',
      '/coming-auctions'
    ].some((route) => route === '/'
      ? path === '/'
      : path === route || path.startsWith(route + '/'));
  }

  private preloadPlayers(): void {
    // Public pages must not trigger player preloading or its dependent
    // active-auction migration and preference reads.
    if (this.isPublicRoute()) return;

    void this.playerService.getPlayers().catch((error: unknown) => {
      // Preloading is an optimization; the destination page can retry normally.
      console.warn('Unable to preload players.', error);
    });
  }

  private updateTelecastCanvas(url: string): void {
    const routePath = url.split('?')[0];
    const requestedPath = window.location.pathname.replace(/\/+$/, '') || '/';
    const isRequestedOverlay = /^\/auction-overlay\/[^/]+$/.test(requestedPath);
    const isTelecastOverlay = /^\/(?:auction-overlay|youtube-live)(?:\/|$)/.test(url);
    if (isRequestedOverlay && !isTelecastOverlay) return;

    document.documentElement.classList.toggle('telecast-overlay', isTelecastOverlay);
    document.body.classList.toggle('telecast-overlay', isTelecastOverlay);
    if (isRequestedOverlay && /^\/auction-overlay\/[^/]+$/.test(routePath)) {
      document.documentElement.classList.remove('telecast-overlay-loading');
    }
  }

  private finishInitialLoad(): void {
    if (this.initialNavigationComplete || this.router.navigated) {
      this.initialPageReady = true;
    }
  }

  private async redirectSignedInLanding(sequence: number): Promise<void> {
    try {
      const user = await this.authService.waitForUser();
      if (!user?.active || sequence !== this.landingNavigationSequence || this.router.url.split('?')[0] !== '/') return;

      if (sequence === this.landingNavigationSequence && this.router.url.split('?')[0] === '/') {
        await this.router.navigateByUrl('/home');
      }
    } catch (error) {
      console.error('Unable to redirect the signed-in user from the home page.', error);
    }
  }

  private onPageShow = (event: PageTransitionEvent): void => {
    // Mobile browsers can restore a frozen page from BFCache without restoring
    // Firebase's live connections. A fresh app boot reconnects those services.
    if (event.persisted) {
      window.location.reload();
    }
  };

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      this.hiddenAt = Date.now();
      return;
    }

    if (this.hiddenAt && Date.now() - this.hiddenAt >= this.resumeReloadDelay) {
      window.location.reload();
    }
    this.hiddenAt = 0;
  };

  private isAuctionOverlayRoute(): boolean {
    const path = isPlatformBrowser(this.platformId)
      ? window.location.pathname
      : this.router.url.split('?')[0];
    return /^\/auction-overlay\/[^/]+\/?$/.test(path);
  }

  get showStartupCover(): boolean {
    return !this.initialPageReady && !this.isAuctionOverlayRoute();
  }

  get showGlobalLoader(): boolean {
    return !this.isAuctionOverlayRoute();
  }

  get showShell(): boolean {
    const publicPaths = ['/', '/login', '/player-registration', '/player-list', '/watch', '/live-screen', '/youtube-live', '/auction-overlay', '/cricket-auction-software', '/how-it-works', '/coming-auctions'];
    return !publicPaths.some((path) => path === '/' ? this.router.url === '/' : this.router.url.startsWith(path));
  }


  get showGlobalFooter(): boolean {
    const path = this.router.url.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
    const excludedFooterRoutes = ['/live-screen', '/auction-overlay', '/youtube-live'];
    const isExcludedRoute = excludedFooterRoutes.some((route) =>
      path === route || path.startsWith(route + '/')
    );
    return !isExcludedRoute;
  }

  get showAboutUsFooterLink(): boolean {
    const path = this.router.url.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
    const isWatchRoute = path === '/watch' || path.startsWith('/watch/');
    return !isWatchRoute && !!this.authService.currentUser$.value;
  }

  get showPublicContact(): boolean {
    const path = this.router.url.split('?')[0];
    return ['/', '/login', '/auction-settings', '/how-it-works'].includes(path);
  }

  trackWhatsAppContact(): void {
    this.analytics.trackEvent('whatsapp_contact', { source: this.router.url || '/' });
  }
}
