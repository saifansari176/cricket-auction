import { Component, OnDestroy } from '@angular/core';
import { AuthService } from '../../../core/services/auth.service';
import { StorageService } from '../../../core/services/storage.service';
import { AiPhotoStudioComponent } from '../../../shared/ai-photo-studio/ai-photo-studio.component';
import { PlayerService } from '../../../core/services/player.service';
import { RouterLink, RouterModule } from '@angular/router';
import { Player } from '../../../core/models/player';
import { createPlayerExcel } from '../../../shared/player-excel';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MessageService } from '../../../core/services/message.service';
import { AuctionService } from '../../../core/services/auction.service';
import { ImagePreviewService } from '../../../shared/image-preview/image-preview.service';
import { createPlayerPdf } from '../../../shared/player-pdf';
import { PaymentService } from '../../../core/services/payment.service';
import { Subscription } from 'rxjs';

@Component({
  selector: 'app-player-list',
  standalone: true,
  imports: [RouterLink, CommonModule, RouterModule, FormsModule, AiPhotoStudioComponent],
  templateUrl: './player-list.component.html',
  styleUrl: './player-list.component.scss'
})
export class PlayerListComponent implements OnDestroy {
  players: Player[] = [];
  brokenPhotoUrls = new Set<string>();
  playerFilter = '';
  playerTypeFilter = '';
  playerStatusFilter = '';
  categoryFilter = '';
  publicPlayerListEnabled = false;
  updatingPublicPlayerList = false;
  activeAuctionId = '';
  publicPlayerListToken = '';
  publicPlayerListSlug = '';
  auctionName = 'Cricbids';
  preparingCatalogue = false;
  pdfDownloadUrl = '';
  exportingExcel = false;
  excelDownloadUrl = '';
  excelExportError = '';
  private destroyed = false;
  paymentEnabled = false;
  private activeAuctionSubscription?: Subscription;
  private paymentSyncErrors = new Set<string>();
  canManageAiPhotos = false;
  selectedPlayerIds: string[] = [];
  aiPhotoInputFile: File | null = null;
  activeAiPlayer: Player | null = null;
  aiPhotoStatuses: Record<string, string> = {};
  aiBatchBusy = false;
  aiBatchTotal = 0;
  aiBatchCompleted = 0;
  aiBatchFailed = 0;
  private aiBatchFirstError = '';
  private aiPhotoQueue: Player[] = [];
  private aiBatchRunId = 0;

  constructor(
    private playerService: PlayerService,
    private auctionService: AuctionService,
    private message: MessageService,
    private imagePreview: ImagePreviewService,
    private paymentService: PaymentService,
    private authService: AuthService,
    private storageService: StorageService
  ) {}

  async ngOnInit(): Promise<void> {
    this.activeAuctionSubscription = this.auctionService.activeAuction$.subscribe((auction) => {
      this.paymentEnabled = auction?.registrationPaymentEnabled === true;
    });
    await this.loadPlayers();
    await this.loadPublicPlayerListSetting();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.activeAuctionSubscription?.unsubscribe();
    if (this.excelDownloadUrl) URL.revokeObjectURL(this.excelDownloadUrl);
    if (this.pdfDownloadUrl) URL.revokeObjectURL(this.pdfDownloadUrl);
  }

  async downloadCatalogue(): Promise<void> {
    if (this.preparingCatalogue || !this.filteredPlayers.length) return;
    if (this.pdfDownloadUrl) {
      this.downloadPreparedFile(this.pdfDownloadUrl, 'Players.pdf');
      return;
    }
    this.preparingCatalogue = true;
    if (this.pdfDownloadUrl) URL.revokeObjectURL(this.pdfDownloadUrl);
    this.pdfDownloadUrl = '';
    try {
      const { bytes } = await createPlayerPdf(this.auctionName, [...this.filteredPlayers]);
      if (this.destroyed) return;
      this.pdfDownloadUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    } catch {
      this.message.error('Unable to prepare the catalogue. Please try again.');
    } finally {
      this.preparingCatalogue = false;
    }
  }

  async loadPlayers() {
    const [players, auction] = await Promise.all([
      this.playerService.getPlayers(),
      this.auctionService.get()
    ]);
    this.paymentSyncErrors.clear();
    this.paymentEnabled = auction?.registrationPaymentEnabled === true;
    const auctionId = auction?.activeAuctionId || auction?.id || '';
    const pending = players.filter((player) =>
      player.paymentStatus === 'Verified'
      && !!player.paymentId
      && Number(player.paymentAmount || 0) <= 0
      && !!auctionId
    );
    const amounts = new Map<string, number>();
    for (let index = 0; index < pending.length; index += 4) {
      await Promise.all(pending.slice(index, index + 4).map(async (player) => {
        try {
          const amount = await this.paymentService.getVerifiedPaymentAmount(auctionId, player.paymentId!);
          amounts.set(player.id || player.mobile, amount);
        } catch (error) {
          this.paymentSyncErrors.add(player.id || player.mobile);
          console.error(`Unable to sync payment ${player.paymentId}:`, error);
        }
      }));
    }
    const loadedPlayers = await Promise.all(players.map(async (player) => {
      const key = player.id || player.mobile;
      if (!amounts.has(key)) return player;
      const updatedPlayer = { ...player, auctionId, paymentAmount: amounts.get(key)! };
      try {
        await this.playerService.updatePlayer(updatedPlayer);
        return updatedPlayer;
      } catch (error) {
        this.paymentSyncErrors.add(key);
        console.error(`Unable to save synced payment amount for ${player.paymentId}:`, error);
        return player;
      }
    }));
    this.players = loadedPlayers.map((player) => ({
      ...player,
      photo: this.normalizePhotoUrl(player.photo)
    }));
  }


  get selectedAiPhotoCount(): number {
    return this.selectedPlayerIds.length;
  }

  get hasPlayersWithoutAiPhoto(): boolean {
    return this.players.some(player => !!player.photo && !player.aiPhoto);
  }

  togglePlayerSelection(player: Player, event: Event): void {
    if (!player.id) return;
    const checked = (event.target as HTMLInputElement).checked;
    this.selectedPlayerIds = checked
      ? [...new Set([...this.selectedPlayerIds, player.id])]
      : this.selectedPlayerIds.filter(id => id !== player.id);
  }

  toggleAllVisiblePlayers(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const ids = this.filteredPlayers.filter(player => !!player.id && !!player.photo && !player.aiPhoto)
      .map(player => player.id!);
    this.selectedPlayerIds = checked
      ? [...new Set([...this.selectedPlayerIds, ...ids])]
      : this.selectedPlayerIds.filter(id => !ids.includes(id));
  }

  generateAllAiPhotos(): void {
    void this.startAiPhotoQueue(this.players);
  }

  generateSelectedAiPhotos(): void {
    const selected = this.players.filter(player => this.selectedPlayerIds.includes(player.id || ''));
    void this.startAiPhotoQueue(selected);
  }

  generatePlayerAiPhoto(player: Player): void {
    void this.startAiPhotoQueue([player]);
  }

  async restoreOriginalPhoto(player: Player): Promise<void> {
    if (!this.canManageAiPhotos || !player.id || !player.originalPhoto || !player.aiPhoto) return;
    try {
      const updated: Player = { ...player, photo: player.originalPhoto, originalPhoto: '', aiPhoto: '' };
      await this.playerService.updatePlayer(updated);
      this.players = this.players.map(item => item.id === updated.id ? updated : item);
      this.message.success('Original player photo restored.');
    } catch (error) {
      this.message.error(error instanceof Error ? error.message : 'Unable to restore the original photo.');
    }
  }

  private async startAiPhotoQueue(players: Player[]): Promise<void> {
    if (!this.canManageAiPhotos || this.aiBatchBusy) return;
    const eligible = players.filter(player => !!player.id && !!player.photo && !player.aiPhoto);
    if (!eligible.length) {
      this.message.info('No eligible players found. Players without photos and players with existing AI photos are skipped.');
      return;
    }
    const runId = ++this.aiBatchRunId;
    this.aiPhotoQueue = [...eligible];
    this.aiPhotoStatuses = {};
    this.aiBatchTotal = eligible.length;
    this.aiBatchCompleted = 0;
    this.aiBatchFailed = 0;
    this.aiBatchFirstError = '';
    this.aiBatchBusy = true;
    this.selectedPlayerIds = [];
    await this.processNextAiPhoto(runId);
  }

  private async processNextAiPhoto(runId: number): Promise<void> {
    if (runId !== this.aiBatchRunId) return;
    if (!this.aiPhotoQueue.length) {
      await this.finishAiPhotoQueue();
      return;
    }

    const player = this.aiPhotoQueue.shift()!;
    this.activeAiPlayer = player;
    this.aiPhotoStatuses[player.id!] = 'Preparing photo…';
    this.aiPhotoInputFile = null;
    try {
      const response = await fetch(player.photo, { mode: 'cors' });
      if (!response.ok) throw new Error('Photo download failed (' + response.status + ').');
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('The player photo URL did not return an image.');
      const extension = blob.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
      if (runId !== this.aiBatchRunId) return;
      this.aiPhotoInputFile = new File([blob], 'player-' + player.id + '.' + extension, { type: blob.type });
    } catch (error) {
      console.warn('Unable to prepare AI photo for ' + player.firstName + ':', error);
      this.recordAiPhotoError(error);
      this.aiBatchFailed++;
      if (player.id) delete this.aiPhotoStatuses[player.id];
      await this.processNextAiPhoto(runId);
    }
  }

  async acceptGeneratedAiPhoto(file: File): Promise<void> {
    const runId = this.aiBatchRunId;
    const player = this.activeAiPlayer;
    if (!player?.id) return;
    try {
      this.aiPhotoStatuses[player.id] = 'Saving photo…';
      const aiPhoto = await this.storageService.uploadAiPlayerImage(file);
      const updated: Player = {
        ...player,
        originalPhoto: player.originalPhoto || player.photo,
        aiPhoto,
        photo: aiPhoto
      };
      await this.playerService.updatePlayer(updated);
      this.players = this.players.map(item => item.id === updated.id ? updated : item);
      this.aiBatchCompleted++;
      delete this.aiPhotoStatuses[player.id];
    } catch (error) {
      console.error('Unable to save AI photo for ' + player.firstName + ':', error);
      this.recordAiPhotoError(error);
      this.aiBatchFailed++;
      delete this.aiPhotoStatuses[player.id];
    }
    this.activeAiPlayer = null;
    this.aiPhotoInputFile = null;
    if (runId === this.aiBatchRunId) await this.processNextAiPhoto(runId);
  }

  onAiPhotoFailed(error: string): void {
    console.warn('AI photo generation failed:', error);
    this.recordAiPhotoError(error);
    this.aiBatchFailed++;
    if (this.activeAiPlayer?.id) delete this.aiPhotoStatuses[this.activeAiPlayer.id];
    this.activeAiPlayer = null;
    this.aiPhotoInputFile = null;
    void this.processNextAiPhoto(this.aiBatchRunId);
  }

  private recordAiPhotoError(error: unknown): void {
    if (this.aiBatchFirstError) return;
    this.aiBatchFirstError = error instanceof Error
      ? error.message
      : String(error || 'Unknown AI photo error');
  }

  updateAiPhotoStatus(status: string): void {
    if (this.activeAiPlayer?.id) this.aiPhotoStatuses[this.activeAiPlayer.id] = status;
  }

  aiPhotoPercent(playerId: string): number | null {
    const status = this.aiPhotoStatuses[playerId] || '';
    const match = status.match(/(\d{1,3})%/);
    return match ? Math.min(100, Number(match[1])) : null;
  }

  aiPhotoLabel(playerId: string): string {
    const status = this.aiPhotoStatuses[playerId] || '';
    if (status.includes('Loading AI model')) return 'Loading model';
    if (status.includes('Preparing')) return 'Preparing';
    if (status.includes('Removing background')) return 'Removing background';
    if (status.includes('Finishing')) return 'Finishing';
    if (status.includes('Saving')) return 'Saving';
    return 'Working';
  }

  cancelAiPhotoQueue(): void {
    this.aiBatchRunId++;
    this.aiPhotoQueue = [];
    this.aiPhotoStatuses = {};
    this.aiPhotoInputFile = null;
    this.activeAiPlayer = null;
    this.aiBatchBusy = false;
    this.message.info('AI photo generation stopped. Completed photos have been saved; originals remain available.');
  }

  private async finishAiPhotoQueue(): Promise<void> {
    this.aiBatchBusy = false;
    this.aiPhotoInputFile = null;
    this.activeAiPlayer = null;
    this.aiPhotoStatuses = {};
    const summary = 'AI photos completed: ' + this.aiBatchCompleted + '/' + this.aiBatchTotal
      + (this.aiBatchFailed ? '; failed: ' + this.aiBatchFailed : '') + '.'
      + (this.aiBatchFirstError ? '\\nFirst error: ' + this.aiBatchFirstError : '');
    if (this.aiBatchFailed) this.message.warning(summary);
    else this.message.success(summary);
  }

  paymentAmountLabel(player: Player): string {
    if (player.paymentStatus !== 'Verified') return '-';
    if (this.paymentSyncErrors.has(player.id || player.mobile)) return 'Payment amount unavailable';
    const amount = Number(player.paymentAmount || 0);
    return amount > 0 ? `₹${amount}` : 'Paid — syncing amount';
  }

  get paidPlayersCount(): number {
    return this.players.filter((player) => player.paymentStatus === 'Verified' && !!player.paymentId).length;
  }

  get totalPaidAmount(): number {
    return this.players
      .filter((player) => player.paymentStatus === 'Verified' && !!player.paymentId)
      .reduce((total, player) => total + Number(player.paymentAmount || 0), 0);
  }

  get pendingPaymentPlayersCount(): number {
    return this.players.filter((player) => player.paymentRequired && player.paymentStatus !== 'Verified').length;
  }

  async deletePlayer(id: string) {
    const confirmed = await this.message.confirm('Delete this player?', 'Delete Player', 'Delete');

    if (!confirmed) {
      return;
    }

    await this.playerService.deletePlayer(id);
    await this.loadPlayers();
  }

  get playerTypes(): string[] {
    return Array.from(new Set(this.players.map((player) => player.playerType).filter(Boolean))).sort();
  }

  get playerStatuses(): string[] {
    return Array.from(new Set(this.players.map((player) => player.status).filter(Boolean))).sort();
  }

get categories(): string[] {
  return Array.from(new Set(this.players.map(player => player.categoryName).filter((name): name is string => !!name))).sort();
}

  get filteredPlayers(): Player[] {
    const search = this.playerFilter.trim().toLowerCase();
    const type = this.playerTypeFilter.trim().toLowerCase();
    const status = this.playerStatusFilter.trim().toLowerCase();
    const category = this.categoryFilter.trim().toLowerCase();

    return this.players.filter((player) => {
      const matchesType = !type || String(player.playerType || '').toLowerCase() === type;
      const matchesStatus = !status || player.status.toLowerCase() === status;
      const matchesCategory = !category
        || (category === '__regular__' && !player.categoryName)
        || player.categoryName?.toLowerCase() === category;
      const matchesSearch = !search || [
        player.firstName, player.lastName, player.mobile, player.jerseyNumber,
        player.playerType, player.status, player.baseBid
      ].some((value) => String(value ?? '').toLowerCase().includes(search));
      return matchesType && matchesStatus && matchesSearch && matchesCategory;
    });
  }

  clearFilters(): void {
    this.playerFilter = '';
    this.playerTypeFilter = '';
    this.playerStatusFilter = '';
    this.categoryFilter = '';
  }

  async togglePublicPlayerList(): Promise<void> {
    if (!this.activeAuctionId || this.updatingPublicPlayerList) return;

    this.updatingPublicPlayerList = true;
    const enabled = !this.publicPlayerListEnabled;
    try {
      const access = await this.auctionService.setPublicPlayerListEnabled(this.activeAuctionId, enabled);
      this.publicPlayerListToken = access.token;
      this.publicPlayerListSlug = access.slug;
      this.publicPlayerListEnabled = enabled;
      this.message.success(enabled ? 'Public player list is now enabled.' : 'Public player list is now disabled.');
    } finally {
      this.updatingPublicPlayerList = false;
    }
  }

  async copyPublicPlayerListLink(): Promise<void> {
    if (!this.publicPlayerListToken) return;
    const link = `${window.location.origin}/player-list/${encodeURIComponent(this.publicPlayerListSlug)}--${encodeURIComponent(this.publicPlayerListToken)}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(link);
      this.message.success('Public player-list link copied.');
      return;
    }
    this.message.info(`Copy public player-list link:\n${link}`);
  }

  private async loadPublicPlayerListSetting(): Promise<void> {
    const auction = await this.auctionService.get();
    this.auctionName = auction?.auctionName || 'Cricbids';
    this.activeAuctionId = auction?.activeAuctionId || auction?.id || '';
    this.publicPlayerListToken = auction?.publicPlayerListToken || '';
    this.publicPlayerListSlug = auction?.publicPlayerListSlug || '';
    this.publicPlayerListEnabled = auction?.publicPlayerListEnabled === true && !!this.publicPlayerListToken;
    const user = await this.authService.waitForUser();
    this.canManageAiPhotos = !!user && this.authService.isAdmin(user);
  }

  async exportExcel(): Promise<void> {
    if (this.exportingExcel || !this.players.length) return;
    if (this.excelDownloadUrl) {
      this.downloadPreparedFile(this.excelDownloadUrl, 'Players.xlsx');
      return;
    }
    this.exportingExcel = true;
    this.excelExportError = '';
    if (this.excelDownloadUrl) URL.revokeObjectURL(this.excelDownloadUrl);
    this.excelDownloadUrl = '';
    try {
      const { bytes } = await createPlayerExcel([...this.players]);
      if (this.destroyed) return;
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      this.excelDownloadUrl = URL.createObjectURL(blob);
    } catch (error: unknown) {
      console.error('Player Excel export failed', error);
      this.excelExportError = 'Unable to export Excel. Please refresh the page and try again.';
      this.message.error(this.excelExportError);
    } finally {
      this.exportingExcel = false;
    }
  }
  private downloadPreparedFile(url: string, filename: string): void {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  }

  private getExportData() {
    return this.players.map(player => ({
      'First Name': player.firstName,
      'Last Name': player.lastName,
      'Mobile': player.mobile,
      'Jersey Number': player.jerseyNumber,
      'Player Type': player.playerType,
      'T-Shirt Size': player.tshirtSize,
      'Trouser Size': player.trouserSize,
      'Base Bid': player.baseBid,
      'Photo': player.photo,
      'Note': player.note,
      'Status': player.status,
      'Payment Status': player.paymentStatus || 'Not paid',
      'Payment Amount': player.paymentStatus === 'Verified' ? Number(player.paymentAmount || 0) : 0
    }));
  }

  async exportCsv(): Promise<void> {
    const rows = this.getExportData();
    const XLSX = await import('xlsx');
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const csv = XLSX.utils.sheet_to_csv(worksheet) + [
      '',
      'Payment Summary,Value',
      `Total Players,${this.players.length}`,
      `Paid Players,${this.paidPlayersCount}`,
      `Pending Payments,${this.pendingPaymentPlayersCount}`,
      `Total Collected,${this.totalPaidAmount}`
    ].join('\n');
    this.downloadFile(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), 'Players.csv');
  }

  async importExcel(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    try {
      const { read, utils } = await import('xlsx');
      const workbook = read(await file.arrayBuffer(), { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      const worksheet = sheetName ? workbook.Sheets[sheetName] : undefined;
      if (!worksheet) {
        this.message.warning('The Excel file does not contain a worksheet.');
        return;
      }

      const excelData = utils.sheet_to_json<Record<string, unknown>>(worksheet);
      await this.importExcelRows(excelData);
    } catch (error) {
      console.error('Player Excel import failed', error);
      this.message.error('Unable to complete Excel import. Some rows may have been saved; refresh the list before retrying.');
    } finally {
      input.value = '';
    }
  }

  private async importExcelRows(excelData: Record<string, unknown>[]): Promise<void> {
    const [existingPlayers, auction] = await Promise.all([
      this.playerService.getPlayers(),
      this.auctionService.get()
    ]);
    const baseBid = Number(auction?.basePlayerPrice ?? 0);

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let limitReached = false;
    const importedMobiles = new Set(existingPlayers.map(player => player.mobile.trim()));
    // Enforce the auction's actual roster capacity against the complete roster
    // loaded at the start of import. canAddPlayer() may intentionally bypass
    // limits for privileged users, but Excel import must never exceed this cap.
    const playerLimit = Math.max(0, Number(auction?.playerLimit ?? 10));
    let remainingSlots = Math.max(0, playerLimit - existingPlayers.length);

    for (let rowIndex = 0; rowIndex < excelData.length; rowIndex++) {
      const row = excelData[rowIndex];
      const firstName = this.getCellValue(row, 'First Name');
      const lastName = this.getCellValue(row, 'Last Name');
      const mobile = this.getCellValue(row, 'Mobile').replace(/\.0$/, '').trim();
      const jerseyNumber = this.getCellValue(row, 'Jersey Number');
      if (!firstName || !lastName || !/^[0-9]{10}$/.test(mobile)
        || (jerseyNumber && !/^[0-9]{1,4}$/.test(jerseyNumber))) {
        skipped++;
        continue;
      }

      if (importedMobiles.has(mobile)) {
        skipped++;
        continue;
      }

      if (remainingSlots <= 0 || !await this.playerService.canAddPlayer()) {
        skipped += excelData.length - rowIndex;
        limitReached = true;
        break;
      }

      importedMobiles.add(mobile);

      const player: Player = {
        firstName,
        lastName,
        mobile,
        jerseyNumber,
        playerType: this.getCellValue(row, 'Player Type'),
        tshirtSize: this.getCellValue(row, 'T-Shirt Size'),
        trouserSize: this.getCellValue(row, 'Trouser Size'),
        baseBid,
        note: this.getCellValue(row, 'Note'),
        photo: this.normalizePhotoUrl(
          this.getCellValue(row, 'Photo URL') || this.getCellValue(row, 'Photo')
        ),
        status: 'Available'
      };

      try {
        if (await this.playerService.savePlayer(player)) {
          imported++;
          remainingSlots--;
        } else {
          skipped++;
        }
      } catch (error) {
        console.error(`Unable to import player ${mobile}:`, error);
        failed++;
      }
    }

    await this.loadPlayers();
    const summary = `Imported: ${imported}\nSkipped: ${skipped}${failed ? `\nFailed: ${failed}` : ''}`;
    if (failed) {
      this.message.error(summary, 'Import Completed with Errors');
    } else {
      this.message.success(summary, 'Import Completed');
    }
    if (limitReached) {
      this.message.warning('Player limit reached. To buy more teams and get unlimited players, contact Saif Ansari: 9823300308 / 9320006789, Saad Ansari: 9699760242, Noor Ansari: 9689950988, Arif Ansari: 8793669939, Raj Ansari: 9175982907.');
    }
  }

  private getCellValue(row: Record<string, unknown>, key: string): string {
    const normalizeHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const expected = normalizeHeader(key);
    const actualKey = Object.keys(row).find((header) => normalizeHeader(header) === expected);
    const value = actualKey ? row[actualKey] : undefined;

    // Excel cells may contain a plain URL or a hyperlink object depending on
    // how the spreadsheet was created. Always persist the actual target URL.
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value).trim();
    }
    if (value && typeof value === 'object') {
      const cell = value as Record<string, unknown>;
      const candidate = cell['hyperlink'] || cell['target'] || cell['text'] || cell['v'];
      return typeof candidate === 'string' || typeof candidate === 'number'
        ? String(candidate).trim()
        : '';
    }
    return '';
  }

  private normalizePhotoUrl(value: unknown): string {
    const url = String(value || '').trim();
    if (!url) return '';

    const driveFileId = this.getGoogleDriveFileId(url);
    if (driveFileId) {
      return `https://drive.google.com/uc?export=view&id=${driveFileId}`;
    }

    return url;
  }

  private getGoogleDriveFileId(url: string): string {
    const openMatch = url.match(/[?&]id=([^&]+)/);
    if (openMatch?.[1]) return openMatch[1];

    const fileMatch = url.match(/\/file\/d\/([^/]+)/);
    if (fileMatch?.[1]) return fileMatch[1];

    const googleusercontentMatch = url.match(/lh\d+\.googleusercontent\.com\/d\/([^/?#=]+)/i);
    if (googleusercontentMatch?.[1]) return googleusercontentMatch[1];

    return '';
  }

  isPhotoBroken(url: string): boolean {
    return this.brokenPhotoUrls.has(url);
  }

markPhotoBroken(url: string): void {
    if (url) {
      this.brokenPhotoUrls.add(url);
    }
  }

  openPreview(url: string, name = ''): void {
    if (url) {
      this.imagePreview.open(url, name);
    }
  }

  private downloadFile(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

}
