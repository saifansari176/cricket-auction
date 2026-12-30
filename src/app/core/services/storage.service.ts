import { Injectable } from '@angular/core';
import { deleteObject, getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { storage } from '../../../firebase.config';
import { LoadingService } from './loading.service';

@Injectable({ providedIn: 'root' })
export class StorageService {
  private readonly maxImageSize = 5 * 1024 * 1024;
  private readonly supportedImageTypes = ['image/jpeg', 'image/png', 'image/webp'];

  constructor(private loading: LoadingService) {}

  async uploadPlayerImage(file: File): Promise<string> {
    return this.loading.track(() => this.uploadRemoteFile(file, 'players'));
  }

  async uploadAiPlayerImage(file: File): Promise<string> {
    return this.loading.track(() => this.uploadRemoteFile(file, 'ai-players'));
  }

  async uploadTeamLogo(file: File): Promise<string> {
    return this.loading.track(() => this.uploadRemoteFile(file, 'teams'));
  }

  async uploadAuctionLogo(file: File): Promise<string> {
    return this.loading.track(() => this.uploadRemoteFile(file, 'auction'));
  }

  async deleteUploadedFile(downloadUrl: string): Promise<void> {
    if (!downloadUrl) return;
    await deleteObject(ref(storage, downloadUrl));
  }

  private async uploadRemoteFile(file: File, folder: string): Promise<string> {
    if (!this.supportedImageTypes.includes(file.type)) {
      throw new Error('Only JPEG, PNG, and WebP images are supported.');
    }
    if (file.size <= 0 || file.size > this.maxImageSize) {
      throw new Error('Image files must be greater than 0 bytes and 5 MB or smaller.');
    }

    const uploadFile = await this.compressImage(file);
    if (!this.supportedImageTypes.includes(uploadFile.type)
      || uploadFile.size <= 0
      || uploadFile.size > this.maxImageSize) {
      throw new Error('The processed image must be JPEG, PNG, or WebP and 5 MB or smaller.');
    }

    const extension = uploadFile.type === 'image/png' ? 'png'
      : uploadFile.type === 'image/webp' ? 'webp' : 'jpg';
    const storageRef = ref(storage, `${folder}/${crypto.randomUUID()}.${extension}`);
    await uploadBytes(storageRef, uploadFile, { contentType: uploadFile.type });
    return getDownloadURL(storageRef);
  }

  private async compressImage(file: File): Promise<File> {
    const bitmap = await createImageBitmap(file);
    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return file;
    }
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.82)
    );
    if (!blob) return file;
    return new File([blob], file.name, { type: blob.type });
  }
}
