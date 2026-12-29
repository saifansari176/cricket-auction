import { CommonModule, isPlatformBrowser } from '@angular/common';
import { Component, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, PLATFORM_ID, inject } from '@angular/core';

interface BackgroundRemoverInstance {
  removeBackground(bitmap: ImageBitmap): Promise<ImageBitmap>;
}

interface AiPhotoStudioBridge {
  BackgroundRemover: {
    load(model: string, options?: { onProgress?: (progress: number) => void }): Promise<BackgroundRemoverInstance>;
  };
  removerPromise: Promise<BackgroundRemoverInstance> | null;
}

declare global {
  interface Window {
    CricbidsAIPhotoStudio?: AiPhotoStudioBridge;
  }
}

@Component({
  selector: 'app-ai-photo-studio',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './ai-photo-studio.component.html',
  styleUrl: './ai-photo-studio.component.scss'
})
export class AiPhotoStudioComponent implements OnChanges, OnDestroy {
  @Input({ required: true }) file!: File;
  @Output() accepted = new EventEmitter<File>();
  @Output() cancelled = new EventEmitter<void>();

  private readonly platformId = inject(PLATFORM_ID);
  private readonly zone = inject(NgZone);
  originalUrl = '';
  resultUrl = '';
  resultFile: File | null = null;
  loading = false;
  progress = 0;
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
    this.resultFile = null;
    this.revokeResult();
    this.revokeOriginal();
    this.originalUrl = URL.createObjectURL(this.file);

    try {
      const bridge = await this.waitForBridge();
      if (currentRun !== this.runId) return;
      if (!bridge.removerPromise) {
        bridge.removerPromise = bridge.BackgroundRemover.load('birefnet_lite', {
          onProgress: (value) => this.zone.run(() => {
            if (currentRun === this.runId) this.progress = Math.round(value * 100);
          })
        });
      }
      const remover = await bridge.removerPromise;
      if (currentRun !== this.runId) return;
      const bitmap = await createImageBitmap(this.file);
      let cutout: ImageBitmap;
      try {
        cutout = await remover.removeBackground(bitmap);
      } finally {
        bitmap.close();
      }
      if (currentRun !== this.runId) {
        cutout.close();
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = cutout.width;
      canvas.height = cutout.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Your browser could not prepare the transparent image.');
      context.drawImage(cutout, 0, 0);
      cutout.close();
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        value => value ? resolve(value) : reject(new Error('Could not create a transparent PNG.')),
        'image/png'
      ));
      if (currentRun !== this.runId) return;
      this.resultFile = new File([blob], this.file.name.replace(/\.[^.]+$/, '') + '-cutout.png', { type: 'image/png' });
      this.resultUrl = URL.createObjectURL(this.resultFile);
      this.progress = 100;
    } catch (error: unknown) {
      if (currentRun !== this.runId) return;
      this.error = error instanceof Error ? error.message : 'AI background removal failed. Please try again.';
      if (/webgl|webgpu|gpu|context/i.test(this.error)) {
        this.error += ' This device or browser may not support the required graphics features.';
      }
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

  private async waitForBridge(): Promise<AiPhotoStudioBridge> {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (window.CricbidsAIPhotoStudio) return window.CricbidsAIPhotoStudio;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('AI Photo Studio could not load. Check your internet connection and refresh the page.');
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
