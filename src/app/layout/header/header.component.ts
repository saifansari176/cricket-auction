import { CommonModule } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';

import { AuctionSettings } from '../../core/models/auction-settings';
import { AppUser } from '../../core/models/app-user';
import { AuthService } from '../../core/services/auth.service';
import { AuctionService } from '../../core/services/auction.service';

@Component({
  selector: 'app-header',
  imports: [CommonModule, RouterLink, RouterLinkActive],
  templateUrl: './header.component.html',
  styleUrl: './header.component.scss'
})
export class HeaderComponent implements OnInit {
  currentUser$;
  menuOpen = false;
  profileOpen = false;
  openSection = '';
  desktopMenuOpen = '';
  currentAuction: AuctionSettings | null = null;

  get isHomePage(): boolean {
    const path = this.router.url.split(/[?#]/, 1)[0];
    return path === '/' || path === '/home';
  }

  constructor(
    private authService: AuthService,
    public router: Router,
    private auctionService: AuctionService
  ) {
    this.currentUser$ = this.authService.currentUser$;

    this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.closeMenu();
        this.closeDesktopMenu();
        this.closeProfile();
        this.openSection = '';
      }
    });
  }

  async ngOnInit(): Promise<void> {
    const auction = await this.auctionService.get();
    this.currentAuction = auction;

    this.auctionService.activeAuction$.subscribe((activeAuction) => {
      this.currentAuction = activeAuction;
    });
  }

  async logout(): Promise<void> {
    await this.authService.logout();
    await this.router.navigateByUrl('/login');
    this.closeMenu();
    this.closeProfile();
  }

  startNormalAuction(): void {
    this.auctionService.startCombinedAuction();
  }

  canManageSettings(user: AppUser | null): boolean {
    return this.auctionService.canManageAuction(this.currentAuction, user);
  }

  toggleMenu(): void {
    this.menuOpen = !this.menuOpen;
    if (this.menuOpen) {
      this.closeDesktopMenu();
      this.closeProfile();
    }
  }

  isSectionActive(section: string): boolean {
    const path = this.router.url.split(/[?#]/, 1)[0];
    const routeGroups: Record<string, string[]> = {
      auction: ['/auction-settings', '/auction'],
      players: ['/players', '/auction/categories'],
      teams: ['/teams'],
      admin: ['/users', '/settings']
    };
    return (routeGroups[section] ?? []).some(route => path === route || path.startsWith(route + '/'));
  }

  toggleSection(section: string): void {
    this.openSection = this.openSection === section ? '' : section;
  }

  closeMenu(): void {
    this.menuOpen = false;
    this.openSection = '';
  }

  toggleDesktopMenu(menu: string): void {
    this.desktopMenuOpen = menu;
  }

  closeDesktopMenu(): void {
    this.desktopMenuOpen = '';
  }

  closeDesktopMenuOnFocusOut(event: FocusEvent): void {
    const nextFocusedElement = event.relatedTarget as Node | null;
    const menuEntry = event.currentTarget as HTMLElement;
    if (!menuEntry.contains(nextFocusedElement)) {
      this.closeDesktopMenu();
    }
  }

  toggleProfile(): void {
    this.profileOpen = !this.profileOpen;
    if (this.profileOpen) this.closeDesktopMenu();
  }

  closeProfile(): void {
    this.profileOpen = false;
  }

  closeProfileOnFocusOut(event: FocusEvent): void {
    const nextFocusedElement = event.relatedTarget as Node | null;
    const profile = event.currentTarget as HTMLElement;
    if (!profile.contains(nextFocusedElement)) this.closeProfile();
  }
}
