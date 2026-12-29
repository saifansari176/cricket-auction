import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import * as XLSX from 'xlsx';

import { AuctionSettings } from '../../../core/models/auction-settings';
import { AuthService } from '../../../core/services/auth.service';
import { StorageService } from '../../../core/services/storage.service';
import { Player } from '../../../core/models/player';
import { AuctionService } from '../../../core/services/auction.service';
import { MessageService } from '../../../core/services/message.service';
import { PaymentService } from '../../../core/services/payment.service';
import { PlayerService } from '../../../core/services/player.service';
import { ImagePreviewService } from '../../../shared/image-preview/image-preview.service';
import { PlayerListComponent } from './player-list.component';

describe('PlayerListComponent', () => {
  let component: PlayerListComponent;
  let fixture: ComponentFixture<PlayerListComponent>;
  let playerService: jasmine.SpyObj<PlayerService>;
  let auctionService: jasmine.SpyObj<AuctionService>;
  let message: jasmine.SpyObj<MessageService>;
  let paymentService: jasmine.SpyObj<PaymentService>;
  let authService: jasmine.SpyObj<AuthService>;
  let storageService: jasmine.SpyObj<StorageService>;

  beforeEach(async () => {
    playerService = jasmine.createSpyObj<PlayerService>(
      'PlayerService',
      ['getPlayers', 'updatePlayer', 'savePlayer', 'canAddPlayer']
    );
    playerService.getPlayers.and.resolveTo([]);
    playerService.updatePlayer.and.resolveTo();
    playerService.savePlayer.and.resolveTo(true);
    playerService.canAddPlayer.and.resolveTo(true);

    auctionService = jasmine.createSpyObj<AuctionService>('AuctionService', ['get']);
    auctionService.get.and.resolveTo(null);
    Object.defineProperty(auctionService, 'activeAuction$', {
      value: new BehaviorSubject<AuctionSettings | null>(null)
    });

    message = jasmine.createSpyObj<MessageService>(
      'MessageService',
      ['success', 'error', 'warning', 'info']
    );
    paymentService = jasmine.createSpyObj<PaymentService>('PaymentService', ['getVerifiedPaymentAmount']);
    authService = jasmine.createSpyObj<AuthService>('AuthService', ['waitForUser', 'isAdmin']);
    authService.waitForUser.and.resolveTo(null);
    authService.isAdmin.and.returnValue(false);
    storageService = jasmine.createSpyObj<StorageService>('StorageService', ['uploadPlayerImage']);

    await TestBed.configureTestingModule({
      imports: [PlayerListComponent],
      providers: [
        provideRouter([]),
        { provide: PlayerService, useValue: playerService },
        { provide: AuctionService, useValue: auctionService },
        { provide: MessageService, useValue: message },
        { provide: PaymentService, useValue: paymentService },
        { provide: AuthService, useValue: authService },
        { provide: StorageService, useValue: storageService },
        { provide: ImagePreviewService, useValue: jasmine.createSpyObj<ImagePreviewService>('ImagePreviewService', ['open']) }
      ]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PlayerListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('keeps the player list available when saving a synced payment amount fails', async () => {
    const player: Player = {
      id: 'player-1',
      firstName: 'Alex',
      lastName: 'Batter',
      mobile: '1234567890',
      jerseyNumber: '1',
      playerType: 'Batsman',
      tshirtSize: 'M',
      trouserSize: 'M',
      photo: '',
      note: '',
      paymentId: 'payment-1',
      paymentStatus: 'Verified',
      paymentAmount: 0,
      baseBid: 100,
      status: 'Available'
    };
    playerService.getPlayers.and.resolveTo([player]);
    playerService.updatePlayer.and.rejectWith(new Error('Write failed'));
    paymentService.getVerifiedPaymentAmount.and.resolveTo(500);
    auctionService.get.and.resolveTo({
      id: 'auction-1',
      activeAuctionId: 'auction-1',
      auctionName: 'Test Auction',
      auctionDate: '',
      logo: '',
      pointsPerTeam: 0,
      playersPerTeam: 0,
      basePlayerPrice: 0,
      bidIncrement: 0,
      minimumBid: 0,
      bidIncreaseBy: 0,
      registrationPaymentEnabled: true
    });

    await component.loadPlayers();

    expect(component.players).toHaveSize(1);
    expect(component.players[0].id).toBe('player-1');
    expect(component.paymentAmountLabel(component.players[0])).toBe('Payment amount unavailable');
  });

  it('reports Excel read failures and resets the file input', async () => {
    const file = {
      arrayBuffer: () => Promise.reject(new Error('Read failed'))
    } as unknown as File;
    const input = { files: [file], value: 'players.xlsx' } as unknown as HTMLInputElement;

    await component.importExcel({ target: input } as unknown as Event);

    expect(message.error).toHaveBeenCalledOnceWith(
      'Unable to complete Excel import. Some rows may have been saved; refresh the list before retrying.'
    );
    expect(input.value).toBe('');
  });

  it('reports failed Excel rows after completing the rest of the import', async () => {
    const worksheet = XLSX.utils.json_to_sheet([
      { 'First Name': 'Alex', 'Last Name': 'Batter', Mobile: '1234567890', 'Jersey Number': '1' }
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Players');
    const file = new File([XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })], 'players.xlsx');
    const input = { files: [file], value: 'players.xlsx' } as unknown as HTMLInputElement;
    playerService.savePlayer.and.rejectWith(new Error('Save failed'));

    await component.importExcel({ target: input } as unknown as Event);

    expect(message.error).toHaveBeenCalledOnceWith(
      'Imported: 0\nSkipped: 0\nFailed: 1',
      'Import Completed with Errors'
    );
    expect(input.value).toBe('');
  });

  it('requires first name, last name and a valid 10-digit mobile during Excel import', async () => {
    await (component as any).importExcelRows([
      { 'First Name': 'Alex', Mobile: '1234567890', 'Jersey Number': '1' },
      { 'Last Name': 'Batter', Mobile: '1234567891', 'Jersey Number': '2' },
      { 'First Name': 'Sam', 'Last Name': 'Player', Mobile: '12345', 'Jersey Number': '3' }
    ]);

    expect(playerService.savePlayer).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledWith('Imported: 0\\nSkipped: 3', 'Import Completed');
  });

  it('does not add an 11th player when the exported roster already contains the 10-player limit', async () => {
    const existingPlayers = Array.from({ length: 10 }, (_, index) => ({
      id: `player-${index + 1}`,
      firstName: `Player${index + 1}`,
      lastName: 'Existing',
      mobile: String(9000000000 + index),
      jerseyNumber: '',
      playerType: '',
      tshirtSize: '',
      trouserSize: '',
      photo: '',
      note: '',
      baseBid: 0,
      status: 'Available'
    })) as Player[];
    playerService.getPlayers.and.resolveTo(existingPlayers);
    playerService.canAddPlayer.and.resolveTo(true);

    const rows = existingPlayers.map(player => ({
      'First Name': player.firstName,
      'Last Name': player.lastName,
      Mobile: player.mobile
    }));
    rows.push({ 'First Name': 'New', 'Last Name': 'Player', Mobile: '9876543210' });

    await (component as any).importExcelRows(rows);

    expect(playerService.savePlayer).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenCalledOnceWith(
      'Player limit reached. To buy more teams and get unlimited players, contact Saif Ansari: 9823300308 / 9320006789, Saad Ansari: 9699760242, Noor Ansari: 9689950988, Arif Ansari: 8793669939, Raj Ansari: 9175982907.'
    );
  });

  it('imports the Photo URL column into the player photo field', async () => {
    const photoUrl = 'https://example.com/player-photo.jpg';

    await (component as any).importExcelRows([
      {
        'First Name': 'Alex',
        'Last Name': 'Batter',
        Mobile: '1234567890',
        'Photo URL': photoUrl
      }
    ]);

    expect(playerService.savePlayer).toHaveBeenCalledWith(
      jasmine.objectContaining({ photo: photoUrl })
    );
  });

  it('reads photo URLs when the Excel header casing or spacing differs', async () => {
    const photoUrl = 'https://example.com/player-photo.jpg';

    await (component as any).importExcelRows([
      {
        ' First Name ': 'Alex',
        'Last Name': 'Batter',
        Mobile: '1234567890',
        'Photo Url ': { hyperlink: photoUrl, text: 'Open player photo' }
      }
    ]);

    expect(playerService.savePlayer).toHaveBeenCalledWith(
      jasmine.objectContaining({ photo: photoUrl })
    );
  });

  it('stops Excel import and shows the existing player-limit warning when the limit is reached', async () => {
    playerService.canAddPlayer.and.resolveTo(false);

    await (component as any).importExcelRows([
      { 'First Name': 'Alex', 'Last Name': 'Batter', Mobile: '1234567890' },
      { 'First Name': 'Sam', 'Last Name': 'Player', Mobile: '1234567891' }
    ]);

    expect(playerService.savePlayer).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenCalledOnceWith(
      'Player limit reached. To buy more teams and get unlimited players, contact Saif Ansari: 9823300308 / 9320006789, Saad Ansari: 9699760242, Noor Ansari: 9689950988, Arif Ansari: 8793669939, Raj Ansari: 9175982907.'
    );
    expect(message.success).toHaveBeenCalledWith('Imported: 0\\nSkipped: 2', 'Import Completed');
  });

});
