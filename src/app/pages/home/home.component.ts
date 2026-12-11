import { CommonModule } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuctionSettings } from '../../core/models/auction-settings';
import { AuctionService } from '../../core/services/auction.service';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './home.component.html',
  styleUrl: './home.component.scss'
})
export class HomeComponent implements OnInit {
  auctions: AuctionSettings[] = [];

  get upcomingAuctions(): AuctionSettings[] {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0')
    ].join('-');

    return this.auctions
      .filter(auction => auction.auctionDate >= todayKey)
      .sort((a, b) => a.auctionDate.localeCompare(b.auctionDate))
      .slice(0, 2);
  }

  constructor(
    private auctionService: AuctionService,
    private router: Router
  ) { }

  async ngOnInit(): Promise<void> {
    try {
      this.auctions = await this.auctionService.getAuctions();
    } catch (error) {
      console.error('Unable to load upcoming auctions on the home page.', error);
    }
  }

  goToLiveAuction(): void {
    this.auctionService.startCombinedAuction();
    void this.router.navigate(['/auction']);
  }
}
