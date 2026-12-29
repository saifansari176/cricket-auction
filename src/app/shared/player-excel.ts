/** Embed small thumbnails instead of full-resolution originals. */
export function loadPlayerThumbnail(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => finish(new Error('Photo timed out')), 15000);
    const finish = (error?: Error, data?: string) => {
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (error) {
        image.src = '';
        reject(error);
      } else resolve(data!);
    };
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 192;
        const context = canvas.getContext('2d');
        if (!context || !image.naturalWidth || !image.naturalHeight) throw new Error('Invalid photo');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        const scale = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        finish(undefined, canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        finish(new Error('Photo cannot be embedded'));
      }
    };
    image.onerror = () => finish(new Error('Photo unavailable'));
    image.src = url;
  });
}

import type { Player } from '../core/models/player';

/** Only consumes loaded players and image URLs; no database requests. */
export async function createPlayerExcel(
  players: Player[],
  loadPhoto: (url: string) => Promise<string> = loadPlayerThumbnail,
  onProgress: (completed: number, total: number) => void = () => {}
): Promise<{ bytes: Uint8Array<ArrayBuffer>; missingPhotos: number }> {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Players');
  sheet.columns = [
    { header: 'First Name', key: 'firstName', width: 20 },
    { header: 'Last Name', key: 'lastName', width: 20 },
    { header: 'Mobile', key: 'mobile', width: 18 },
    { header: 'Player Type', key: 'playerType', width: 20 },
    { header: 'T-Shirt Size', key: 'tshirtSize', width: 16 },
    { header: 'Jersey Number', key: 'jerseyNumber', width: 16 }
  ];
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF143F71' } };
  sheet.getRow(1).height = 24;
  for (const player of players) {
    sheet.addRow({
      firstName: player.firstName,
      lastName: player.lastName,
      mobile: player.mobile,
      playerType: player.playerType,
      tshirtSize: player.tshirtSize,
      jerseyNumber: player.jerseyNumber
    });
  }
  return { bytes: new Uint8Array(await workbook.xlsx.writeBuffer()), missingPhotos: 0 };
}
