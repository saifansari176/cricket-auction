import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, PLATFORM_ID, inject } from '@angular/core';

interface BackgroundRemoverInstance {
  removeBackground(bitmap: ImageBitmap): Promise<ImageBitmap>;
}

// Keep the initialized model alive while the app session is open. The SDK
// separately caches the downloaded weight files through the browser Cache API.
let backgroundRemoverPromise: Promise<BackgroundRemoverInstance> | null = null;

@Component({
  selector: 'app-ai-photo-studio',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './ai-photo-studio.component.html',
  styleUrl: './ai-photo-studio.component.scss'
})
export class AiPhotoStudioComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) file!: File;
  @Input() autoAccept = false;
  @Output() accepted = new EventEmitter<File>();
  @Output() cancelled = new EventEmitter<void>();
  @Output() failed = new EventEmitter<string>();
  @Output() statusChange = new EventEmitter<string>();

  private readonly platformId = inject(PLATFORM_ID);
  private readonly zone = inject(NgZone);
  originalUrl = '';
  resultUrl = '';
  resultFile: File | null = null;
  loading = false;
  progress = 0;
  stage = 'Preparing AI Photo Studio…';
  error = '';
  private runId = 0;

  ngOnChanges(): void {
    if (this.file) void this.process();
  }

  ngOnDestroy(): void {
    this.runId++;
    this.revokePreviews();
  }

  async process(): Promise<void> {
    if (!isPlatformBrowser(this.platformId) || !this.file) return;
    const currentRun = ++this.runId;
    this.loading = true;
    this.error = '';
    this.progress = 0;
    this.stage = 'Loading AI model…';
    this.statusChange.emit(this.stage);
    this.resultFile = null;
    this.revokeResult();
    this.revokeOriginal();
    this.originalUrl = URL.createObjectURL(this.file);

    try {
      // Load the pinned SDK from the app's own Angular bundle. Model weights
      // remain version-pinned on the upstream CDN and are cached by the SDK.
      if (!backgroundRemoverPromise) {
        backgroundRemoverPromise = import('@katana-video/web-bg-removal')
          .then(({ BackgroundRemover }) => BackgroundRemover.load('birefnet_lite', {
            backend: 'auto',
            dtype: 'auto',
            weightsBaseUrl: 'https://cdn.katana.video/web-bg-removal/v/0.1.0/',
            onProgress: (value: number) => this.zone.run(() => {
              if (currentRun === this.runId) {
                this.progress = Math.round(value * 100);
                this.statusChange.emit(value >= 1 ? 'Preparing photo…' : 'Loading AI model… ' + Math.round(value * 100) + '%');
              }
            })
          }))
          .catch(error => {
            backgroundRemoverPromise = null;
            throw error;
          });
      }
      const remover = await backgroundRemoverPromise;
      if (currentRun !== this.runId) return;
      if (typeof createImageBitmap !== 'function') {
        throw new Error('This browser cannot process local images. Please use the latest Chrome, Edge, or Safari.');
      }

      // Model loading and inference are separate stages. Keep the UI responsive
      // and cap inference dimensions so large phone photos do not stall the tab.
      this.zone.run(() => {
        if (currentRun === this.runId) {
          this.progress = 100;
          this.stage = 'Preparing photo…';
          this.statusChange.emit(this.stage);
        }
      });
      const sourceBitmap = await createImageBitmap(this.file);
      const inputScale = Math.min(1, 1600 / Math.max(sourceBitmap.width, sourceBitmap.height));
      const inputCanvas = document.createElement('canvas');
      inputCanvas.width = Math.max(1, Math.round(sourceBitmap.width * inputScale));
      inputCanvas.height = Math.max(1, Math.round(sourceBitmap.height * inputScale));
      const inputContext = inputCanvas.getContext('2d');
      if (!inputContext) {
        sourceBitmap.close();
        throw new Error('Your browser could not prepare the player photo.');
      }
      inputContext.drawImage(sourceBitmap, 0, 0, inputCanvas.width, inputCanvas.height);
      sourceBitmap.close();
      const bitmap = await createImageBitmap(inputCanvas);
      let cutout: ImageBitmap;
      try {
        this.zone.run(() => {
          if (currentRun === this.runId) {
            this.stage = 'Removing background…';
            this.statusChange.emit(this.stage);
          }
        });
        cutout = await remover.removeBackground(bitmap);
      } finally {
        bitmap.close();
      }
      if (currentRun !== this.runId) {
        cutout.close();
        return;
      }
      this.zone.run(() => {
        if (currentRun === this.runId) {
          this.stage = 'Finishing cutout…';
          this.statusChange.emit(this.stage);
        }
      });
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) {
        cutout.close();
        throw new Error('Your browser could not prepare the transparent image.');
      }

      // Detect the complete player silhouette, then keep the full head,
      // shoulders and a generous upper-chest/jersey area in the final cutout.
      canvas.width = cutout.width;
      canvas.height = cutout.height;
      context.drawImage(cutout, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (pixels.data[(y * canvas.width + x) * 4 + 3] > 18) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      cutout.close();

      if (maxX < minX || maxY < minY) {
        throw new Error('The AI could not detect the player clearly. Try a brighter, front-facing photo.');
      }

      const subjectHeight = maxY - minY + 1;
      // 48% ended around the face on many portrait photos. 76% retains
      // shoulders and enough jersey/chest for a recognisable player cutout.
      const upperBodyCropBottom = Math.min(
        canvas.height - 1,
        minY + Math.round(subjectHeight * 0.76)
      );
      let upperBodyMinX = canvas.width, upperBodyMaxX = -1;
      for (let y = minY; y <= upperBodyCropBottom; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (pixels.data[(y * canvas.width + x) * 4 + 3] > 18) {
            upperBodyMinX = Math.min(upperBodyMinX, x);
            upperBodyMaxX = Math.max(upperBodyMaxX, x);
          }
        }
      }

      const cropSubjectWidth = upperBodyMaxX >= upperBodyMinX
        ? upperBodyMaxX - upperBodyMinX + 1
        : maxX - minX + 1;
      // Extra horizontal breathing room prevents the shoulder edges being clipped.
      const sidePadding = Math.round(cropSubjectWidth * 0.18);
      const topPadding = Math.round(subjectHeight * 0.035);
      const cropX = Math.max(0, (upperBodyMaxX >= upperBodyMinX ? upperBodyMinX : minX) - sidePadding);
      const cropY = Math.max(0, minY - topPadding);
      const cropWidth = Math.min(canvas.width - cropX, cropSubjectWidth + sidePadding * 2);
      const cropHeight = Math.min(canvas.height - cropY, upperBodyCropBottom - cropY + 1);

      const portrait = document.createElement('canvas');
      const outputScale = Math.min(1, 1600 / Math.max(cropWidth, cropHeight));
      portrait.width = Math.max(1, Math.round(cropWidth * outputScale));
      portrait.height = Math.max(1, Math.round(cropHeight * outputScale));
      const portraitContext = portrait.getContext('2d');
      if (!portraitContext) throw new Error('Your browser could not prepare the player portrait.');
      portraitContext.drawImage(
        canvas, cropX, cropY, cropWidth, cropHeight,
        0, 0, portrait.width, portrait.height
      );

      const blob = await new Promise<Blob>((resolve, reject) => portrait.toBlob(
        value => value ? resolve(value) : reject(new Error('Could not create a transparent PNG.')),
        'image/png'
      ));
      if (currentRun !== this.runId) return;
      this.resultFile = new File([blob], this.file.name.replace(/\.[^.]+$/, '') + '-cutout.png', { type: 'image/png' });
      this.resultUrl = URL.createObjectURL(this.resultFile);
      this.progress = 100;
      if (this.autoAccept) this.accepted.emit(this.resultFile);
    } catch (error: unknown) {
      if (currentRun !== this.runId) return;
      this.error = error instanceof Error ? error.message : 'AI player cutout failed. Please try again.';
      if (/webgl|webgpu|gpu|context/i.test(this.error)) {
        this.error += ' This device or browser may not support the required graphics features.';
      }
      this.failed.emit(this.error);
    } finally {
      if (currentRun === this.runId) this.loading = false;
    }
  }

  acceptResult(): void {
    if (this.resultFile) this.accepted.emit(this.resultFile);
  }

  useOriginal(): void {
    if (this.file) this.accepted.emit(this.file);
  }


  private revokeResult(): void {
    if (this.resultUrl) URL.revokeObjectURL(this.resultUrl);
    this.resultUrl = '';
  }

  private revokeOriginal(): void {
    if (this.originalUrl) URL.revokeObjectURL(this.originalUrl);
    this.originalUrl = '';
  }

  private revokePreviews(): void {
    this.revokeResult();
    this.revokeOriginal();
  }
}
