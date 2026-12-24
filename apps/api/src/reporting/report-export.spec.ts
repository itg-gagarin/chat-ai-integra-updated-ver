import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import type { AuthPrincipal } from '../auth/auth-token.service';
import type { DataScope } from '../auth/departments';
import { reportContent, reportText } from './report-content';
import { ReportExportService } from './report-export.service';
import type { ReportingService, ReportingSummary } from './reporting.service';

// pdf-parse's index reads a sample file when it is not required by a parent module.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfText = async (buffer: Buffer) => ((await (require('pdf-parse/lib/pdf-parse.js') as (data: Buffer) => Promise<{ text: string; numpages: number }>)(buffer)));

const person = (role: AuthPrincipal['role'], departments: string[]) => ({ sub: '1', email: 'admin@example.test', role, departments }) as unknown as AuthPrincipal;
const NOW = new Date('2026-12-24T20:15:00Z');

const summary = (departments: string[] | null, topics = 2): ReportingSummary => ({
  window_days: 30, departments,
  totals: { conversations: 12, messages: 40, auto_replied: 10, forwarded: 9, held_back: 0, needs_manual_review: 1, manual_review_rate: 8.3, forward_rate: 75 },
  latency_seconds: { inbound_to_auto_reply: { average: 42, p90: 60, measured: 10 }, inbound_to_pic: { average: 5400, p90: 7200, measured: 9 } },
  categories: [{
    category: 'SALES', conversations: 12, share: 100, messages: 40, auto_replied: 10, forwarded: 9, needs_manual_review: 1, closed: 3, resolved: null, whatsapp: 8, email: 4,
    topics: Array.from({ length: topics }, (_, index) => ({ code: `T${index}`, label: index ? `Topic ${index}` : '=1+1', group: null, conversations: index ? 0 : 6, whatsapp: 6, email: 0 })),
  }],
  others_reasons: [],
});

function service(options: { confidential?: boolean; known?: boolean; topics?: number } = {}) {
  const read = vi.fn(async (_days: number, scope: DataScope) => summary(scope.all ? null : [...scope.categories], options.topics));
  const query = vi.fn(async () => ({ rows: options.known === false ? [] : [{ confidential: options.confidential ?? false }] }));
  return { read, files: new ReportExportService({ summary: read } as unknown as ReportingService, { query } as never) };
}

describe('report files', () => {
  it('keeps figures as numbers in Excel and text as text', async () => {
    const { files } = service();
    const file = await files.export(person('SUPER_ADMIN', []), { format: 'xlsx', days: '30' }, NOW);
    // Already the 25th in Jakarta.
    expect(file.filename).toBe('report-30d-2026-12-25.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as never);
    expect(workbook.worksheets).toHaveLength(3);
    const categories = workbook.worksheets[1]!;
    expect(categories.getCell('A2').value).toBe('SALES');
    expect(categories.getCell('B2').value).toBe(12);
    expect(categories.getCell('E2').value).toBe(1);
    expect(categories.getCell('J2').value).toBe('-');
    // A topic an admin named "=1+1" is a name, not a formula.
    expect(workbook.worksheets[2]!.getCell('A2').type).toBe(ExcelJS.ValueType.String);
  });

  it('writes the same figures in the PDF, over as many pages as it takes', async () => {
    const { files } = service({ topics: 90 });
    const file = await files.export(person('SUPER_ADMIN', []), { format: 'pdf', lang: 'id' }, NOW);
    expect(file.filename).toBe('laporan-30d-2026-12-25.pdf');
    const { text, numpages } = await pdfText(file.buffer);
    expect(text).toContain('Laporan ITG-Assistant');
    expect(text).toContain('Topic 89');
    expect(text).toContain('1,5 jam');
    expect(numpages).toBeGreaterThan(2);
    expect(numpages).toBeLessThan(6);
    expect(text).toContain(`${numpages} / ${numpages}`);
  });

  it('refuses another format', async () => {
    await expect(service().files.export(person('SUPER_ADMIN', []), { format: 'csv' })).rejects.toThrow('xlsx or pdf');
    await expect(service().files.export(person('SUPER_ADMIN', []), { format: 'constructor' })).rejects.toThrow('xlsx or pdf');
  });

  it('covers a department admin’s own departments, and no other', async () => {
    const { files, read } = service();
    await files.export(person('DEPARTMENT_ADMIN', ['HR', 'JOB']), {}, NOW);
    expect(read).toHaveBeenLastCalledWith(30, { all: false, categories: ['HR', 'JOB'] });
    const one = await files.export(person('DEPARTMENT_ADMIN', ['HR', 'JOB']), { department: 'HR', days: '7' }, NOW);
    expect(read).toHaveBeenLastCalledWith(7, { all: false, categories: ['HR'] });
    expect(one.filename).toContain('-HR-');
    await expect(files.export(person('DEPARTMENT_ADMIN', ['HR']), { department: 'SALES' })).rejects.toThrow('another department');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('never opens a confidential department to an account that does not have it', async () => {
    const { files, read } = service({ confidential: true });
    await expect(files.export(person('ANALYST', []), { department: 'INTERNAL_AUDIT' })).rejects.toThrow('confidential');
    expect(read).not.toHaveBeenCalled();
    await files.export(person('SUPER_ADMIN', []), { department: 'INTERNAL_AUDIT' }, NOW);
    expect(read).toHaveBeenLastCalledWith(30, { all: false, categories: ['INTERNAL_AUDIT'] });
    await expect(service({ known: false }).files.export(person('SUPER_ADMIN', []), { department: 'NOPE' })).rejects.toThrow('No such department');
  });

  it('says a missing figure is missing', () => {
    expect(reportText(null, 'seconds', 'en')).toBe('–');
    expect(reportText(42, 'seconds', 'en')).toBe('42 s');
    expect(reportText(12.5, 'percent', 'id')).toBe('12,5%');
    expect(reportContent(summary([]), { language: 'en', madeBy: '-', madeAt: '', from: '', to: '' }).about[0]![1]).toBe('-');
  });
});
