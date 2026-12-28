import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { assertDepartment, teamsWithin, scopeOf, type DataScope } from '../auth/departments';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { DatabaseService } from '../database/database.service';
import { reportContent } from './report-content';
import { reportPdf, reportWorkbook } from './report-files';
import { ReportingService } from './reporting.service';

export const REPORT_FORMATS = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
} as const;
export type ReportFormat = keyof typeof REPORT_FORMATS;

export interface ReportFile { filename: string; type: string; buffer: Buffer }

/** "2026-12-24 13:15" in Indonesia's time, whatever the server's clock is set to. */
const jakarta = (date: Date) => new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

/** The Reporting page as a file, over the departments the caller may see. */
@Injectable()
export class ReportExportService {
  private readonly logger = new Logger(ReportExportService.name);

  constructor(private readonly reporting: ReportingService, private readonly database: DatabaseService) {}

  async export(user: AuthPrincipal | undefined, query: { format?: string; days?: string; department?: string; lang?: string }, now = new Date()): Promise<ReportFile> {
    const format = query.format ?? 'xlsx';
    if (!Object.hasOwn(REPORT_FORMATS, format)) throw new BadRequestException('format must be xlsx or pdf');
    const language = query.lang === 'id' ? 'id' : 'en';
    const summary = await this.reporting.summary(query.days ? Number(query.days) : 30, await this.scope(user, query.department));
    const content = reportContent(summary, {
      language, madeBy: user?.email ?? '-', madeAt: jakarta(now),
      from: jakarta(new Date(now.getTime() - summary.window_days * 86_400_000)).slice(0, 10), to: jakarta(now).slice(0, 10),
    });
    const buffer = format === 'pdf' ? await reportPdf(content, now) : await reportWorkbook(content, now);
    const who = summary.departments?.length === 1 ? `-${summary.departments[0]!.replace(/[^\w-]/g, '')}` : '';
    this.logger.log(JSON.stringify({ event: 'report_exported', admin: user?.email, format, days: summary.window_days, departments: summary.departments }));
    return {
      filename: `${language === 'id' ? 'laporan' : 'report'}${who}-${summary.window_days}d-${jakarta(now).slice(0, 10)}.${format}`,
      type: REPORT_FORMATS[format as ReportFormat], buffer,
    };
  }

  /** One department narrows what the caller sees and never widens it, a confidential one included. */
  private async scope(user: AuthPrincipal | undefined, department: string | undefined): Promise<DataScope> {
    const scope = scopeOf(user);
    if (!department) return scope;
    assertDepartment(user, department);
    if (scope.all) {
      const found = (await this.database.query<{ confidential: boolean }>('SELECT confidential FROM message_categories WHERE code = $1', [department])).rows[0];
      if (!found) throw new NotFoundException('No such department');
      if (found.confidential && scope.hide_confidential) throw new ForbiddenException('This department is confidential');
    }
    const teams = scope.all ? [] : teamsWithin(scope.teams, department);
    return { all: false, categories: [department], ...(teams.length ? { teams } : {}) };
  }
}
