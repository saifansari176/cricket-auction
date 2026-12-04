import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PublicHeaderComponent } from '../../../shared/public-header/public-header.component';

@Component({
  selector: 'app-cricket-auction-software',
  standalone: true,
  imports: [PublicHeaderComponent, RouterLink],
  templateUrl: './cricket-auction-software.component.html',
  styleUrl: './cricket-auction-software.component.scss'
})
export class CricketAuctionSoftwareComponent {}
