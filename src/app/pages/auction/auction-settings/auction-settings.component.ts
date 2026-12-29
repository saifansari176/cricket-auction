import { nonBlank, wholeNumber } from '../../../shared/validation/validators';
import { fieldError } from '../../../shared/validation/field-error.component';
import { CommonModule } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { Component, OnDestroy, inject } from '@angular/core';
import {
  FormBuilder,
  FormsModule,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { AuctionService } from '../../../core/services/auction.service';
import { PlayerService } from '../../../core/services/player.service';
import { TeamService } from '../../../core/services/team.service';
import { StorageService } from '../../../core/services/storage.service';
import { AuctionSettings } from '../../../core/models/auction-settings';
import { MessageService } from '../../../core/services/message.service';
import { AuthService } from '../../../core/services/auth.service';
import { AppUser } from '../../../core/models/app-user';
import { Player } from '../../../core/models/player';
import { PaymentService } from '../../../core/services/payment.service';
import { ImageCropperComponent } from '../../../shared/image-cropper/image-cropper.component';

interface PaymentSummary {
  registrations: number;
  paidRegistrations: number;
  pendingRegistrations: number;
  totalCollected: number;
  registrationFee: number;
}

interface PaymentRecord {
  playerName: string;
  mobile: string;
  amount: number;
  paymentId: string;
  paidAt: string;
}

@Component({
  selector: 'app-auction-settings',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    ImageCropperComponent
  ],
  templateUrl: './auction-settings.component.html',
  styleUrls: ['./auction-settings.component.scss']
})
export class AuctionSettingsComponent implements OnDestroy {

  readonly fieldError = fieldError;

  private fb = inject(FormBuilder);
  private route = inject(ActivatedRoute);

  private auctionService = inject(AuctionService);
  private playerService = inject(PlayerService);
  private teamService = inject(TeamService);

  private storageService = inject(StorageService);
  private message = inject(MessageService);
  private authService = inject(AuthService);
  private paymentService = inject(PaymentService);

  loading = false;

  uploading = false;

  logoPreview = '';
  cropFile: File | null = null;
  isLogoDragOver = false;
  private pendingLogoFile: File | null = null;
  private localPreviewUrl = '';

  ngOnDestroy(): void {
    this.clearLocalPreview();
  }

  auctions: AuctionSettings[] = [];
  auctionFilter = '';

  activeAuction: AuctionSettings | null = null;
  currentUser: AppUser | null = null;
  isAdmin = false;

  selectedAuctionId = '';

  paymentSummary: PaymentSummary | null = null;
  paymentSummaryLoading = false;
  paymentRecords: PaymentRecord[] = [];

  showForm = false;

  private selectionBeforeForm: { auction: AuctionSettings | null; id: string } | null = null;

  shareAuction: AuctionSettings | null = null;

  form = this.fb.group({

    logo: [''],

    auctionName: ['', [Validators.required, nonBlank]],

    auctionDate: ['', Validators.required],

    organizerName: ['', [Validators.required, nonBlank]],

    organizerContact: ['', [Validators.required, Validators.maxLength(10), Validators.pattern(/^\+?[0-9\s()-]{7,20}$/)]],

    pointsPerTeam: [0, [Validators.required, Validators.min(1)]],

    bidIncreaseBy: [0, [Validators.required, Validators.min(1)]],

    playersPerTeam: [0, [Validators.required, Validators.min(1), wholeNumber]],

    teamLimit: [2, [Validators.required, Validators.min(1), wholeNumber]],

    playerLimit: [10, [Validators.required, Validators.min(1), wholeNumber]],

    basePlayerPrice: [0, [Validators.required, Validators.min(1)]],

    maximumBid: [0, [Validators.min(0)]],

  });


  async ngOnInit() {

    this.loading = true;

    try {

      await this.loadAuctions();
      this.currentUser = await this.authService.waitForUser();
      this.isAdmin = this.authService.isAdmin(this.currentUser);

      const data = await this.auctionService.get();

      if (data) {

        const auctionId = data.activeAuctionId || '';
        this.activeAuction = this.auctions.find((auction) => auction.id === auctionId) || data;
      this.selectedAuctionId = data.activeAuctionId || this.activeAuction.id || '';

      }

      if (this.activeAuction) {
        await this.loadPaymentSummary(this.activeAuction);
      }

      if (!this.selectedAuctionId && this.auctions.length === 0 && !this.isAdmin) {
        this.createNewAuction();
      }

    }
    catch (error) {

      console.error(error);

      this.message.error('Unable to load Auction Settings.');

    }

    this.loading = false;

    // Dedicated route paths force a fresh page instance for these actions.
    // This avoids stale UI when navigating from Auction List.
    const actionRoute = this.route.snapshot.routeConfig?.path;
    if (actionRoute === 'auction-settings/create') {
      this.createNewAuction();
    } else if (actionRoute === 'auction-settings/share') {
      const auctionToShare = this.activeAuction
        || this.auctions.find((auction) => auction.id === this.selectedAuctionId)
        || null;
      if (auctionToShare) {
        this.showForm = false;
        this.shareAuction = auctionToShare;
      } else {
        this.message.warning('Please select an auction before opening Share Auction Links.');
      }
    }

  }

  async loadAuctions(): Promise<void> {

    this.auctions = await this.auctionService.getAuctions();

  }


  get filteredAuctions(): AuctionSettings[] {
    const filter = this.auctionFilter.trim().toLowerCase();
    if (!filter) return this.auctions;

    return this.auctions.filter((auction) => [
      auction.auctionName, auction.auctionDate, auction.createdByEmail,
      auction.pointsPerTeam, auction.playersPerTeam, auction.basePlayerPrice
    ].some((value) => String(value ?? '').toLowerCase().includes(filter)));
  }

  selectAuction(auction: AuctionSettings): void {

    this.activeAuction = auction;

    this.selectedAuctionId = auction.id || '';

    this.form.patchValue({

      logo: auction.logo,

      auctionName: auction.auctionName,

      auctionDate: auction.auctionDate,

      organizerName: auction.organizerName || '',

      organizerContact: auction.organizerContact || '',

      pointsPerTeam: Number(auction.pointsPerTeam),

      bidIncreaseBy: Number(auction.bidIncreaseBy),

      playersPerTeam: Number(auction.playersPerTeam),

      teamLimit: Number(auction.teamLimit ?? 2),

      playerLimit: Number(auction.playerLimit ?? 10),

      basePlayerPrice: Number(auction.basePlayerPrice),

      maximumBid: Number(auction.maximumBid || 0),

    });

    this.logoPreview = auction.logo || '';

    void this.loadPaymentSummary(auction);

  }

  private async loadPaymentSummary(auction: AuctionSettings): Promise<void> {
    if (!auction.id) {
      this.paymentSummary = null;
      return;
    }

    this.paymentSummaryLoading = true;
    try {
      const players = await this.auctionService.getPlayersForAuction(auction.id);
      const paymentPlayers = await Promise.all(players.map((player) => this.restorePaymentAmount(auction.id!, player)));
      const paidPlayers = paymentPlayers.filter((player) => this.isPaidRegistration(player));
      const registrationFee = Number(auction.registrationPaymentAmount || 0);
      const totalCollected = paidPlayers.reduce(
        (total, player) => total + Number(player.paymentAmount || 0),
        0
      );

      // Ignore a slow response after the user has selected another auction.
      if (this.selectedAuctionId !== auction.id) return;

      this.paymentSummary = {
        registrations: players.length,
        paidRegistrations: paidPlayers.length,
        pendingRegistrations: players.filter((player) => player.paymentRequired && !this.isPaidRegistration(player)).length,
        totalCollected,
        registrationFee
      };
      this.paymentRecords = paidPlayers
        .map((player) => ({
          playerName: `${player.firstName} ${player.lastName}`.trim() || 'Player',
          mobile: player.mobile || '-',
          amount: Number(player.paymentAmount || 0),
          paymentId: player.paymentId || '-',
          paidAt: player.paymentPaidAt || ''
        }))
        .sort((a, b) => b.paidAt.localeCompare(a.paidAt));
    } catch (error) {
      console.error('Unable to load payment summary:', error);
      if (this.selectedAuctionId === auction.id) {
        this.paymentSummary = null;
        this.paymentRecords = [];
      }
    } finally {
      if (this.selectedAuctionId === auction.id) this.paymentSummaryLoading = false;
    }
  }

  private isPaidRegistration(player: Player): boolean {
    return player.paymentStatus === 'Verified' && !!player.paymentId;
  }

  /** Backfill legacy verified registrations with Razorpay's recorded amount once. */
  private async restorePaymentAmount(auctionId: string, player: Player): Promise<Player> {
    if (!this.isPaidRegistration(player) || Number(player.paymentAmount || 0) > 0 || !player.paymentId) {
      return player;
    }

    try {
      const paymentAmount = await this.paymentService.getVerifiedPaymentAmount(auctionId, player.paymentId);
      const updatedPlayer = { ...player, auctionId, paymentAmount };
      await this.playerService.updatePlayer(updatedPlayer);
      return updatedPlayer;
    } catch (error) {
      console.error(`Unable to restore payment amount for ${player.paymentId}:`, error);
      return player;
    }
  }

  async activateAuction(auction: AuctionSettings): Promise<void> {

    if (!auction.id) {

      return;

    }

    this.loading = true;

    try {

      await this.auctionService.setActiveAuction(auction.id);

      this.selectAuction(auction);

      this.showForm = false;
      this.selectionBeforeForm = null;

      this.message.success(`"${auction.auctionName}" selected successfully.`, 'Auction Selected');

    }
    catch (error) {

      console.error(error);

      this.message.error('Unable to select auction.');

    }

    this.loading = false;

  }

  editAuction(auction: AuctionSettings): void {

    this.rememberSelection();

    this.selectAuction(auction);

    this.showForm = true;

  }



  createNewAuction(): void {

    this.rememberSelection();

    this.showForm = true;

    this.activeAuction = null;

      this.selectedAuctionId = '';
      this.paymentSummary = null;
      this.paymentRecords = [];

    this.logoPreview = '';
    this.cropFile = null;
    this.pendingLogoFile = null;
    this.clearLocalPreview();

    this.form.reset({

      logo: '',

      auctionName: '',

      auctionDate: '',

      organizerName: '',

      organizerContact: '',

      pointsPerTeam: 0,

      bidIncreaseBy: 0,

      playersPerTeam: 0,

      teamLimit: 2,

      playerLimit: 10,

      basePlayerPrice: 0,

      maximumBid: 0,

    });

  }

  cancelForm(): void {

    this.showForm = false;

    this.logoPreview = '';
    this.cropFile = null;
    this.pendingLogoFile = null;
    this.clearLocalPreview();

    this.form.reset();

    if (this.selectionBeforeForm) {
      this.activeAuction = this.selectionBeforeForm.auction;
      this.selectedAuctionId = this.selectionBeforeForm.id;
      this.selectionBeforeForm = null;
    }

  }

  private rememberSelection(): void {
    if (!this.showForm) {
      this.selectionBeforeForm = {
        auction: this.activeAuction,
        id: this.selectedAuctionId
      };
    }
  }

  clearDefaultZero(controlName: string): void {

    const control = this.form.get(controlName);

    if (Number(control?.value ?? 0) === 0) {

      control?.setValue(null);

    }

  }

  async deleteAuction(auction: AuctionSettings): Promise<void> {

    if (!auction.id) {

      return;

    }

    const confirmed = await this.message.confirm(`Permanently delete "${auction.auctionName}"? This removes its players, teams, bids, categories, settings, and auction-owned photos/logos. This action cannot be undone.`, 'Permanently Delete Auction', 'Delete Permanently');

    if (!confirmed) {

      return;

    }

    try {

      this.loading = true;

      await this.auctionService.deleteAuction(auction.id);

      await this.loadAuctions();

      if (this.selectedAuctionId === auction.id) {

        this.cancelForm();

        this.activeAuction = null;

        this.selectedAuctionId = '';
        this.paymentSummary = null;
        this.paymentRecords = [];

      }

      this.message.success('Auction deleted successfully.');

    } catch (error) {

      console.error('Unable to delete auction:', error);

      const responseError = error && typeof error === 'object' && 'error' in error
        ? (error as { error?: unknown }).error
        : null;
      const serverMessage = responseError && typeof responseError === 'object' && 'error' in responseError
        ? (responseError as { error?: unknown }).error
        : null;
      const errorMessage = typeof serverMessage === 'string' && serverMessage.trim()
        ? serverMessage
        : 'Unable to delete auction. Please check the server logs for details.';
      this.message.error(errorMessage);

    }

    this.loading = false;

  }

  playerRegistrationFormPopup(auction: AuctionSettings): void {
    this.shareAuction = auction;
  }

  closeSharePopup(): void {
    this.shareAuction = null;
  }

  async toggleRegistrationLink(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const enabled = !this.shareAuction.registrationLinkEnabled;
    await this.auctionService.setRegistrationLinkEnabled(this.shareAuction.id, enabled);
    this.shareAuction.registrationLinkEnabled = enabled;

    const auction = this.auctions.find((item) => item.id === this.shareAuction?.id);
    if (auction) auction.registrationLinkEnabled = enabled;
  }

  async saveRegistrationPaymentSettings(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const paymentEnabled = this.shareAuction.registrationPaymentEnabled === true;
    const amount = Number(this.shareAuction.registrationPaymentAmount || 0);
    if (paymentEnabled && (!Number.isFinite(amount) || amount < 1)) {
      this.message.warning('Enter a registration fee of at least ₹1 before enabling online payment.');
      return;
    }

    try {
      await this.auctionService.setRegistrationPaymentSettings(this.shareAuction.id, paymentEnabled, amount);
      const auction = this.auctions.find((item) => item.id === this.shareAuction?.id);
      if (auction) {
        auction.registrationPaymentEnabled = paymentEnabled;
        auction.registrationPaymentAmount = paymentEnabled ? amount : 0;
      }
      if (this.activeAuction?.id === this.shareAuction.id) {
        this.activeAuction.registrationPaymentEnabled = paymentEnabled;
        this.activeAuction.registrationPaymentAmount = paymentEnabled ? amount : 0;
        void this.loadPaymentSummary(this.activeAuction);
      }
      this.message.success(paymentEnabled ? 'Online payment is enabled for this registration link.' : 'Online payment is disabled for this registration link.');
    } catch (error) {
      console.error(error);
      this.message.error('Unable to save registration payment settings.');
    }
  }

  onRegistrationPaymentToggle(enabled: boolean): void {
    if (!this.shareAuction) return;
    this.shareAuction.registrationPaymentEnabled = enabled;

    // Disabling payment needs no fee input, so persist it immediately.
    if (!enabled) {
      void this.saveRegistrationPaymentSettings();
    }
  }

  async togglePublicLiveView(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const enabled = this.shareAuction.publicLiveViewEnabled !== false;
    await this.auctionService.setPublicLiveViewEnabled(this.shareAuction.id, !enabled);
    this.shareAuction.publicLiveViewEnabled = !enabled;

    const auction = this.auctions.find((item) => item.id === this.shareAuction?.id);
    if (auction) auction.publicLiveViewEnabled = !enabled;
  }

  async copyRegistrationLink(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const link = `${window.location.origin}/player-registration?auctionId=${encodeURIComponent(this.shareAuction.id)}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      this.message.success('Registration link copied.');
      return;
    }

    this.message.info(`Copy registration link:\n${link}`);
  }

  async copyPublicTournamentLink(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const link = `${window.location.origin}/watch/${encodeURIComponent(this.shareAuction.id)}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      this.message.success('Public live auction and reports link copied.');
      return;
    }

    this.message.info(`Copy public tournament link:\n${link}`);
  }

  async copyLiveScreenLink(): Promise<void> {
    if (!this.shareAuction?.id) return;

    const link = `${window.location.origin}/live-screen/${encodeURIComponent(this.shareAuction.id)}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      this.message.success('Live screen link copied.');
      return;
    }

    this.message.info(`Copy live screen link:\n${link}`);
  }

  async copyTelecastOverlayLink(): Promise<void> {
    if (!this.shareAuction?.id) return;
    const link = `${window.location.origin}/auction-overlay/${encodeURIComponent(this.shareAuction.id)}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      this.message.success('Telecast overlay link copied.');
      return;
    }
    this.message.info(`Copy telecast overlay link:\n${link}`);
  }

  onLogoChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) this.selectLogoFile(file);
  }

  onLogoDrop(event: DragEvent): void {
    event.preventDefault();
    this.isLogoDragOver = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) this.selectLogoFile(file);
  }

  private selectLogoFile(file: File): void {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      this.message.warning('Please select a JPEG, PNG, or WebP image.');
      return;
    }
    if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
      this.message.warning('Auction logo must be 5 MB or smaller.');
      return;
    }
    this.cropFile = file;
  }

  uploadCroppedLogo(file: File): void {
    this.cropFile = null;
    this.pendingLogoFile = file;
    this.form.patchValue({ logo: 'pending-upload' });
    this.clearLocalPreview();
    this.localPreviewUrl = URL.createObjectURL(file);
    this.logoPreview = this.localPreviewUrl;
  }

  private clearLocalPreview(): void {
    if (this.localPreviewUrl) {
      URL.revokeObjectURL(this.localPreviewUrl);
      this.localPreviewUrl = '';
    }
  }

  async save() {

    if (this.loading || this.uploading) return;

    if (this.cropFile) {
      this.message.warning('Please finish or cancel logo cropping before saving.');
      return;
    }

    if (!this.selectedAuctionId && !this.pendingLogoFile && !this.form.value.logo) {
      this.message.warning('Auction logo is required. Please upload an image before saving.');
      return;
    }

    if (this.form.invalid) {

      this.form.markAllAsTouched();

      return;

    }

    const basePlayerPrice = Number(this.form.value.basePlayerPrice);
    const maximumBid = Number(this.form.value.maximumBid);
    if (maximumBid > 0 && maximumBid < basePlayerPrice) {
      this.form.controls.maximumBid.setErrors({ belowBasePrice: true });
      this.form.controls.maximumBid.markAsTouched();
      this.message.warning('Maximum Bid must be equal to or higher than Base Player Price.');
      return;
    }

    const settings: AuctionSettings = {

      logo: this.form.value.logo || '',

      auctionName: this.form.value.auctionName || '',

      auctionDate: this.form.value.auctionDate || '',

      organizerName: this.form.value.organizerName?.trim() || '',

      organizerContact: this.form.value.organizerContact?.trim() || '',

      pointsPerTeam: Number(this.form.value.pointsPerTeam),

      bidIncrement: Number(this.form.value.bidIncreaseBy),

      bidIncreaseBy: Number(this.form.value.bidIncreaseBy),

      playersPerTeam: Number(this.form.value.playersPerTeam),

      teamLimit: Number(this.form.value.teamLimit),

      playerLimit: Number(this.form.value.playerLimit),

      basePlayerPrice,

      maximumBid,

    };
    let uploadedLogoUrl = '';
    let auctionSaved = false;
    try {

      this.loading = true;

      if (this.pendingLogoFile) {
        this.uploading = true;
        try {
          uploadedLogoUrl = await this.storageService.uploadAuctionLogo(this.pendingLogoFile);
          settings.logo = uploadedLogoUrl;
        } finally {
          this.uploading = false;
        }
      }

      const savedAuctionId = await this.auctionService.save(settings, this.selectedAuctionId || undefined);
      auctionSaved = true;

      await this.playerService.updateAuctionDefaultsForPlayers(
        savedAuctionId,
        settings.basePlayerPrice,
        settings.bidIncreaseBy
      );

      await this.teamService.reconcileTeams(
        settings.pointsPerTeam,
        settings.playersPerTeam
      );

      await this.loadAuctions();

      const savedAuction = this.auctions.find((auction) => auction.id === savedAuctionId);

      if (savedAuction) {

        this.selectAuction(savedAuction);

      }

      this.showForm = false;
      this.selectionBeforeForm = null;
      this.pendingLogoFile = null;
      this.clearLocalPreview();

      this.message.success('Auction settings saved successfully.');

    }
    catch (error) {

      console.error(error);
      if (uploadedLogoUrl && !auctionSaved) {
        try { await this.storageService.deleteUploadedFile(uploadedLogoUrl); }
        catch (cleanupError) { console.warn('Unable to clean up uploaded auction logo:', cleanupError); }
      }

      this.message.error('Unable to save Auction Settings.');

    }

    this.loading = false;

  }

}
