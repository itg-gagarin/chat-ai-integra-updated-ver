import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import type { DataScope } from '../auth/departments';
import { categoryInScopeSql, categoryParameter, scopeParameter } from '../channels/conversation-scope';
import { DatabaseService } from '../database/database.service';
import { MailerService } from '../mail/mailer.service';
import { errorText, logEvent } from '../observability/structured-log';
import { conversationCategoryJoins } from '../reporting/conversation-category.sql';
import { HR_MISCONDUCT_DESK, AUDIT_MISCONDUCT_DESK } from '../orchestrator/misconduct-report';
import { reminderDay, workingDaysBefore } from './reminder-rules';

export const REMINDERS_KEY = 'enquiry_reminders';
const LAST_RUN_KEY = 'enquiry_reminders_last_day';

export const ReminderSettingsSchema = z.object({
  enabled: z.boolean(),
  pic_days: z.number().int().min(1).max(10),
  department_days: z.number().int().min(1).max(20),
}).refine((value) => value.department_days > value.pic_days, { path: ['department_days'], message: 'harus lebih lama dari pengingat PIC' });
type ReminderValues = z.infer<typeof ReminderSettingsSchema>;
export interface ReminderSettings extends ReminderValues {
  /** Enquiries handed over before this are history: nobody is reminded of them and they are not counted. */
  since: string;
  updated_at: string | null;
  updated_by_email: string | null;
}
const DEFAULTS: ReminderValues = { enabled: true, pic_days: 1, department_days: 2 };

/**
 * Enquiries a PIC has and nobody marked Resolved, in the categories that use the Resolved button.
 * One a person took over in the dashboard is being answered; staff numbers are not customers.
 */
const OPEN_SQL = `
  SELECT c.id, labelled.category, category.label, category.confidential OR sent.routing_key IN ('${HR_MISCONDUCT_DESK.routing_key}', '${AUDIT_MISCONDUCT_DESK.routing_key}') AS confidential,
         ct.display_name, sent.at, p.name AS pic_name, CASE WHEN p.active THEN p.email END AS pic_email
  FROM conversations c
  JOIN contacts ct ON ct.id = c.contact_id AND NOT ct.is_staff
  JOIN LATERAL (
    SELECT min(f.forwarded_at) AS at, (array_agg(f.pic_id ORDER BY f.forwarded_at DESC))[1] AS pic_id,
           (array_agg(f.routing_key ORDER BY f.forwarded_at DESC))[1] AS routing_key
    FROM message_categorizations f WHERE f.conversation_id = c.id AND f.forward_status = 'SENT'
  ) sent ON sent.at IS NOT NULL
  LEFT JOIN pic_contacts p ON p.id = sent.pic_id
  ${conversationCategoryJoins('c')}
  JOIN message_categories category ON category.code = labelled.category AND category.resolvable
  WHERE c.resolved_at IS NULL AND c.status <> 'TAKEN_OVER' AND sent.at >= $1::timestamptz`;

interface OpenEnquiry {
  id: string; category: string; label: string; confidential: boolean | null; display_name: string | null; at: Date | string;
  pic_name: string | null; pic_email: string | null;
}
type Kind = 'pic' | 'department';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const day = (value: Date | string) => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(value));

/**
 * Reminders for enquiries that stay open (docs/AI-QUALITY-PLAN.md, step 2): the PIC after one
 * working day, the admins of the department after two, each enquiry once per step and everything
 * for one person in one email a morning. What the customer wrote is never in the mail, only the
 * link; a confidential enquiry goes to its PIC alone and without a name.
 */
@Injectable()
export class EnquiryRemindersService {
  private readonly logger = new Logger(EnquiryRemindersService.name);

  constructor(private readonly database: DatabaseService, private readonly mailer: MailerService) {}

  async settings(): Promise<ReminderSettings> {
    // The first read starts the clock, so an update never reminds anybody of the whole history.
    await this.database.query('INSERT INTO app_settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING',
      [REMINDERS_KEY, JSON.stringify({ ...DEFAULTS, since: new Date().toISOString() })]);
    const row = (await this.database.query<{ value: ReminderValues & { since: string }; updated_at: Date | string; email: string | null }>(
      'SELECT s.value, s.updated_at, a.email FROM app_settings s LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1', [REMINDERS_KEY])).rows[0]!;
    return { ...DEFAULTS, ...row.value, updated_at: row.email ? new Date(row.updated_at).toISOString() : null, updated_by_email: row.email };
  }

  async save(input: ReminderValues, actorId: string | null): Promise<ReminderSettings> {
    const { since } = await this.settings();
    await this.database.query(`UPDATE app_settings SET value = $2, updated_by = ${knownAdmin('$3')}, updated_at = now() WHERE key = $1`,
      [REMINDERS_KEY, JSON.stringify({ ...input, since }), actorId]);
    logEvent(this.logger, 'warn', 'enquiry_reminders_changed', { ...input, actor: actorId });
    return this.settings();
  }

  /** Called every quarter of an hour by the worker; does its work once a working day. */
  async run(now = new Date()): Promise<{ sent: number; failed: number }> {
    const settings = await this.settings();
    const today = reminderDay(now);
    if (!settings.enabled || !today) return { sent: 0, failed: 0 };
    const last = (await this.database.query<{ value: string }>('SELECT value FROM app_settings WHERE key = $1', [LAST_RUN_KEY])).rows[0]?.value;
    if (last === today) return { sent: 0, failed: 0 };

    const result = { sent: 0, failed: 0 };
    for (const [kind, days] of [['pic', settings.pic_days], ['department', settings.department_days]] as const) {
      const due = (await this.database.query<OpenEnquiry>(
        `${OPEN_SQL} AND sent.at <= $2::timestamptz
           AND NOT EXISTS (SELECT 1 FROM conversation_reminders r WHERE r.conversation_id = c.id AND r.kind = $3)
         ORDER BY sent.at LIMIT 500`, [settings.since, workingDaysBefore(now, days).toISOString(), kind])).rows;
      for (const [to, enquiries] of await this.recipients(kind, due)) {
        if (await this.remind(to, kind, enquiries, today)) result.sent += 1; else result.failed += 1;
      }
    }
    // A mail that failed is tried again a quarter of an hour later; those that went out are on record.
    if (!result.failed) {
      await this.database.query('INSERT INTO app_settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
        [LAST_RUN_KEY, JSON.stringify(today)]);
    }
    if (result.sent || result.failed) logEvent(this.logger, 'info', 'enquiry_reminders_sent', result);
    return result;
  }

  /** Open enquiries by age, for the departments the caller may see. */
  async open(scope: DataScope, now = new Date()) {
    const { since } = await this.settings();
    const limit = scopeParameter(scope);
    const [open, categories] = await Promise.all([
      this.database.query<{ category: string; at: Date | string }>(`${OPEN_SQL}${limit ? ` AND ${categoryInScopeSql('labelled.category', '$2', 'c.id')}` : ''}`, limit ? [since, limit] : [since]),
      this.database.query<{ code: string; label: string }>(`SELECT code, label FROM message_categories mc WHERE mc.resolvable${limit ? ` AND ${categoryInScopeSql('mc.code', '$1')}` : ''} ORDER BY code`, limit ? [categoryParameter(scope)] : []),
    ]);
    const age = (value: Date | string) => (now.getTime() - new Date(value).getTime()) / 86_400_000;
    return {
      since,
      departments: categories.rows.map(({ code, label }) => {
        const ages = open.rows.filter((row) => row.category === code).map((row) => age(row.at));
        return {
          category: code, label, total: ages.length,
          under_1_day: ages.filter((days) => days < 1).length,
          days_1_to_3: ages.filter((days) => days >= 1 && days < 3).length,
          over_3_days: ages.filter((days) => days >= 3).length,
        };
      }),
    };
  }

  private async recipients(kind: Kind, due: OpenEnquiry[]): Promise<Map<string, OpenEnquiry[]>> {
    const byPerson = new Map<string, OpenEnquiry[]>();
    const add = (email: string | null, enquiry: OpenEnquiry) => {
      const to = email?.trim().toLowerCase();
      if (to) byPerson.set(to, [...byPerson.get(to) ?? [], enquiry]);
    };
    if (kind === 'pic') {
      for (const enquiry of due) add(enquiry.pic_email, enquiry);
      return byPerson;
    }
    if (!due.length) return byPerson;
    const admins = (await this.database.query<{ email: string; departments: string[] }>(
      `SELECT email, departments FROM admin_users WHERE role = 'DEPARTMENT_ADMIN' AND status = 'ACTIVE'`)).rows;
    for (const enquiry of due) {
      if (!enquiry.confidential) for (const admin of admins) if (admin.departments.includes(enquiry.category)) add(admin.email, enquiry);
    }
    return byPerson;
  }

  private async remind(to: string, kind: Kind, enquiries: OpenEnquiry[], today: string): Promise<boolean> {
    try {
      const domain = await this.mailer.messageIdDomain();
      await this.mailer.send({ to, message_id: `<reminder-${kind}-${today}-${enquiries[0]!.id}@${domain}>`, ...reminderMail(kind, enquiries) });
      await this.database.query('INSERT INTO conversation_reminders(conversation_id, kind) SELECT unnest($1::uuid[]), $2 ON CONFLICT DO NOTHING',
        [enquiries.map((enquiry) => enquiry.id), kind]);
      return true;
    } catch (error) {
      logEvent(this.logger, 'error', 'enquiry_reminder_failed', { kind, enquiries: enquiries.length, error: errorText(error) });
      return false;
    }
  }
}

/** In Indonesian, like every other mail to a PIC. */
export function reminderMail(kind: Kind, enquiries: OpenEnquiry[], frontend = process.env.FRONTEND_URL): { subject: string; text: string; html: string } {
  const base = frontend?.trim().replace(/\/+$/, '');
  const total = enquiries.length;
  const intro = kind === 'pic'
    ? `Ada ${total} percakapan yang sudah diteruskan kepada Anda dan belum ditandai selesai.`
    : `Ada ${total} percakapan di departemen Anda yang belum ditandai selesai oleh PIC-nya.`;
  const outro = 'Bila sudah ditangani, buka percakapannya di dashboard lalu klik Selesai (Resolved). Bila belum, mohon segera hubungi pengirimnya.';
  const lines = enquiries.map((enquiry) => ({
    text: [
      `[${enquiry.label}]`, enquiry.confidential ? 'Percakapan rahasia' : enquiry.display_name?.trim() || 'Tanpa nama',
      `diteruskan ${day(enquiry.at)}`, ...(kind === 'department' && enquiry.pic_name ? [`PIC: ${enquiry.pic_name}`] : []),
    ].join(' · '),
    link: base ? `${base}/conversations/${enquiry.id}` : null,
  }));
  return {
    subject: kind === 'pic' ? `Pengingat: ${total} percakapan menunggu Anda` : `Pengingat: ${total} percakapan departemen belum selesai`,
    text: [intro, '', ...lines.map(({ text, link }) => `- ${text}${link ? `\n  ${link}` : ''}`), '', outro].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111827"><p>${escapeHtml(intro)}</p><ul>${lines.map(({ text, link }) =>
      `<li style="margin:6px 0">${link ? `<a href="${escapeHtml(link)}">${escapeHtml(text)}</a>` : escapeHtml(text)}</li>`).join('')}</ul><p>${escapeHtml(outro)}</p></div>`,
  };
}
