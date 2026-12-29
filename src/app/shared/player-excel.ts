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
