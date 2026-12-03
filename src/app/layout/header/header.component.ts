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
  activeDesktopMenu = '';
  currentAuction: AuctionSettings | null = null;

  constructor(
    private authService: AuthService,
    public router: Router,
    private auctionService: AuctionService
  ) {
    this.currentUser$ = this.authService.currentUser$;
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) this.closeAllMenus();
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
    this.closeAllMenus();
    await this.authService.logout();
    await this.router.navigateByUrl('/login');
  }

  startNormalAuction(): void {
    this.auctionService.startCombinedAuction();
  }

  canManageSettings(user: AppUser | null): boolean {
    return this.auctionService.canManageAuction(this.currentAuction, user);
  }

  toggleMenu(): void {
    this.menuOpen = !this.menuOpen;
    this.activeDesktopMenu = '';
    this.profileOpen = false;
    this.openSection = '';
  }

  toggleSection(section: string): void {
    this.openSection = this.openSection === section ? '' : section;
  }

  closeSectionOnFocusOut(event: FocusEvent, section: string): void {
    const nextFocusedElement = event.relatedTarget as Node | null;
    const accordion = event.currentTarget as HTMLElement;
    if (this.openSection === section && !accordion.contains(nextFocusedElement)) this.openSection = '';
  }

  openDesktopMenu(menu: string): void {
    if (this.menuOpen) return;
    this.activeDesktopMenu = menu;
    this.profileOpen = false;
  }

  toggleDesktopMenu(menu: string): void {
    this.activeDesktopMenu = this.activeDesktopMenu === menu ? '' : menu;
    this.profileOpen = false;
  }

  closeDesktopMenu(menu?: string): void {
    if (!menu || this.activeDesktopMenu === menu) this.activeDesktopMenu = '';
  }

  closeAllMenus(): void {
    this.menuOpen = false;
    this.profileOpen = false;
    this.activeDesktopMenu = '';
    this.openSection = '';
  }

  toggleProfile(): void {
    this.profileOpen = !this.profileOpen;
    this.activeDesktopMenu = '';
    this.menuOpen = false;
  }

  closeProfileOnFocusOut(event: FocusEvent): void {
    const nextFocusedElement = event.relatedTarget as Node | null;
    const profile = event.currentTarget as HTMLElement;
    if (!profile.contains(nextFocusedElement)) this.profileOpen = false;
  }
}