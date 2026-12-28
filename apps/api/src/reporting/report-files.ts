import { createRequire } from 'node:module';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { reportText, type ReportContent, type ReportTable, type ReportUnit, type ReportValue } from './report-content';

const GREEN = '4B7C3C';
const TINT = 'DCEBCF';
const SAND = 'F3ECDF';
const LINE = 'E9E0D2';
const INK = '33281E';
const MUTED = '6D5E50';

// --- Excel ------------------------------------------------------------------------------

/** Excel's own number formats, so the figures stay numbers a person can add up. */
const FORMAT: Partial<Record<ReportUnit, string>> = { count: '#,##0', percent: '0.0%', seconds: '#,##0.0' };
const cell = (value: ReportValue, unit: ReportUnit) => (typeof value !== 'number' ? value ?? '-' : unit === 'percent' ? value / 100 : unit === 'seconds' ? value / 60 : value);
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${argb}` } });

/** Excel allows 31 characters and none of these in a sheet's name, and no two sheets with one name. */
function sheetName(workbook: ExcelJS.Workbook, wanted: string) {
  const clean = wanted.replace(/[\\/?*[\]:']/g, ' ').trim();
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? '' : ` ${index}`;
    const name = clean.slice(0, 31 - suffix.length) + suffix;
    if (!workbook.worksheets.some((sheet) => sheet.name.toLowerCase() === name.toLowerCase())) return name;
  }
}

function addTable(sheet: ExcelJS.Worksheet, table: ReportTable) {
  const header = sheet.addRow(table.columns.map((column) => column.label));
  header.eachCell((target, index) => {
    target.font = { bold: true, color: { argb: `FF${INK}` } };
    target.fill = fill(TINT);
    target.alignment = { horizontal: table.columns[index - 1]!.unit === 'text' ? 'left' : 'right' };
  });
  for (const values of table.rows) {
    const row = sheet.addRow(values.map((value, index) => cell(value, table.columns[index]!.unit)));
    row.eachCell((target, index) => {
      const { unit } = table.columns[index - 1]!;
      if (FORMAT[unit]) target.numFmt = FORMAT[unit]!;
      target.alignment = { horizontal: unit === 'text' ? 'left' : 'right' };
    });
  }
}

/** A summary sheet, then one sheet per table. Text goes into plain string cells, which Excel never runs as a formula. */
export async function reportWorkbook(content: ReportContent, now: Date): Promise<Buffer> {
  const id = content.language === 'id';
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ITG-Assistant';
  workbook.created = now;

  const summary = workbook.addWorksheet(id ? 'Ringkasan' : 'Summary');
  summary.columns = [{ width: 42 }, { width: 48 }];
  summary.addRow([content.title]).font = { bold: true, size: 16, color: { argb: `FF${GREEN}` } };
  summary.addRow([]);
  for (const pair of content.about) summary.addRow(pair).getCell(1).font = { color: { argb: `FF${MUTED}` } };
  summary.addRow([]);
  for (const figure of content.figures) {
    const row = summary.addRow([figure.unit === 'seconds' ? `${figure.label} (${id ? 'menit' : 'minutes'})` : figure.label, cell(figure.value, figure.unit)]);
    const value = row.getCell(2);
    if (FORMAT[figure.unit]) value.numFmt = FORMAT[figure.unit]!;
    value.font = { bold: true };
    value.alignment = { horizontal: 'left' };
  }
  summary.addRow([]);
  for (const note of content.notes) {
    const row = summary.addRow([note]);
    summary.mergeCells(row.number, 1, row.number, 2);
    row.getCell(1).alignment = { wrapText: true, vertical: 'top' };
    row.getCell(1).font = { italic: true, color: { argb: `FF${MUTED}` } };
    row.height = 32;
  }

  for (const table of content.tables) {
    const sheet = workbook.addWorksheet(sheetName(workbook, table.title), { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    addTable(sheet, table);
    table.columns.forEach((column, index) => {
      const longest = Math.max(column.label.length, ...table.rows.map((row) => String(row[index] ?? '').length));
      sheet.getColumn(index + 1).width = Math.min(60, Math.max(12, longest + 3));
    });
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: table.columns.length } };
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// --- PDF --------------------------------------------------------------------------------

const files = createRequire(__filename);
const font = (path: string) => files.resolve(`@fontsource/${path}`);
const MARGIN = 40;
const ROW = 20;

/** The same content on A4, in the dashboard's two typefaces. */
export async function reportPdf(content: ReportContent, now: Date): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, bufferPages: true, info: { Title: content.title, Author: 'ITG-Assistant', CreationDate: now } });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('text', join(__dirname, 'fonts/TeXGyreHeros-400.otf'));
  doc.registerFont('strong', join(__dirname, 'fonts/TeXGyreHeros-700.otf'));
  doc.registerFont('title', font('plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff'));

  const width = doc.page.width - MARGIN * 2;
  const bottom = doc.page.height - MARGIN - 24;
  const text = (value: ReportValue, unit: ReportUnit) => reportText(value, unit, content.language);
  /** One line that never wraps: long words end in an ellipsis. */
  const line = (value: string, x: number, y: number, room: number, align: 'left' | 'right' = 'left') =>
    doc.text(value, x, y, { width: room, align, lineBreak: false, ellipsis: true, height: 14 });

  doc.font('title').fontSize(20).fillColor(`#${GREEN}`).text(content.title, MARGIN, MARGIN);
  let y = doc.y + 10;
  for (const [label, value] of content.about) {
    doc.font('text').fontSize(9.5).fillColor(`#${MUTED}`);
    line(label, MARGIN, y, 90);
    doc.fillColor(`#${INK}`).text(value, MARGIN + 95, y, { width: width - 95 });
    y = Math.max(doc.y, y + 13) + 3;
  }

  y += 12;
  const box = (width - 16) / 3;
  content.figures.forEach((figure, index) => {
    const x = MARGIN + (index % 3) * (box + 8);
    const top = y + Math.floor(index / 3) * 62;
    doc.roundedRect(x, top, box, 54, 6).fill(`#${SAND}`);
    doc.font('text').fontSize(8.5).fillColor(`#${MUTED}`);
    line(figure.label, x + 10, top + 9, box - 20);
    doc.font('title').fontSize(16).fillColor(`#${INK}`).text(text(figure.value, figure.unit), x + 10, top + 25, { width: box - 20, lineBreak: false });
  });
  y += Math.ceil(content.figures.length / 3) * 62 + 14;

  for (const table of content.tables) {
    // A number column is as wide as its heading; words get the rest, the first column (names) most of it.
    const size = table.columns.length > 7 ? 7.5 : 9;
    doc.font('strong').fontSize(size);
    const numbers = table.columns.map((column) => (column.unit === 'text' ? 0 : Math.max(44, doc.widthOfString(column.label) + 14)));
    const left = width - numbers.reduce((sum, each) => sum + each, 0);
    const words = table.columns.filter((column) => column.unit === 'text').length;
    const rooms = numbers.map((each, index) => each || (words === 1 ? left : index === 0 ? left * 0.6 : (left * 0.4) / (words - 1)));
    const row = (values: string[], top: number, head: boolean) => {
      let x = MARGIN;
      doc.font(head ? 'strong' : 'text').fontSize(size).fillColor(`#${INK}`);
      values.forEach((value, index) => {
        const isWord = table.columns[index]!.unit === 'text';
        const room = rooms[index]!;
        // A long name gets smaller before it gets cut.
        doc.fontSize(size);
        const wide = doc.widthOfString(value);
        if (wide > room - 9) doc.fontSize(Math.max(6.5, (size * (room - 9)) / wide));
        // The typeface stands tall above its capitals: this puts them in the middle of the row.
        line(value, x + 5, top + ROW / 2 - size * 0.78, room - 8, isWord ? 'left' : 'right');
        x += room;
      });
    };
    const head = () => {
      doc.rect(MARGIN, y, width, ROW).fill(`#${TINT}`);
      row(table.columns.map((column) => column.label), y, true);
      y += ROW;
    };
    // A title is never left alone at the foot of a page.
    if (y + 26 + ROW * 3 > bottom) { doc.addPage(); y = MARGIN; }
    doc.font('title').fontSize(12).fillColor(`#${INK}`).text(table.title, MARGIN, y, { width });
    y = doc.y + 8;
    head();
    for (const values of table.rows) {
      if (y + ROW > bottom) { doc.addPage(); y = MARGIN; head(); }
      row(values.map((value, index) => text(value, table.columns[index]!.unit)), y, false);
      doc.moveTo(MARGIN, y + ROW).lineTo(MARGIN + width, y + ROW).lineWidth(0.5).strokeColor(`#${LINE}`).stroke();
      y += ROW;
    }
    y += 22;
  }

  doc.font('text').fontSize(8.5).fillColor(`#${MUTED}`);
  for (const note of content.notes) {
    if (y + 26 > bottom) { doc.addPage(); y = MARGIN; }
    doc.text(note, MARGIN, y, { width });
    y = doc.y + 4;
  }

  const { start, count } = doc.bufferedPageRange();
  for (let page = start; page < start + count; page += 1) {
    doc.switchToPage(page);
    // Below the margin pdfkit would start a new page for the footer itself.
    doc.page.margins.bottom = 0;
    doc.font('text').fontSize(8).fillColor(`#${MUTED}`);
    line(content.about[0]![1], MARGIN, doc.page.height - MARGIN, width - 80);
    line(`${page - start + 1} / ${count}`, MARGIN + width - 70, doc.page.height - MARGIN, 70, 'right');
  }
  doc.end();
  return finished;
}
