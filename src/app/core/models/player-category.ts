export interface PlayerCategory {
  id?: string;
  auctionId: string;
  name: string;
  basePrice: number;
  maximumBid?: number;
  bidIncreaseBy?: number;
}
