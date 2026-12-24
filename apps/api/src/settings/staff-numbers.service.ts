import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { knownAdmin } from '../auth/known-admin.sql';
import { DatabaseService } from '../database/database.service';
import { logEvent } from '../observability/structured-log';
import { normaliseWaNumber, type TestingNumber } from './testing-mode.service';

export const STAFF_NUMBERS_KEY = 'staff_numbers';

export const StaffNumbersSchema = z.object({
  numbers: z.array(z.object({
    wa_number: z.string().trim().min(6).max(32).refine((value) => normaliseWaNumber(value).length >= 8, 'nomor WhatsApp tidak valid'),
    note: z.string().trim().max(120).default(''),
  })).max(300),
});

/** ` $n is on the staff list`: the saved list decides for a contact that writes for the first time. */
export const isStaffNumberSql = (externalId: string) => `EXISTS (SELECT 1 FROM app_settings staff
  WHERE staff.key = '${STAFF_NUMBERS_KEY}' AND staff.value->'digits' ? regexp_replace(split_part(${externalId}, '@', 1), '\\D', '', 'g'))`;

export interface StaffNumbers { numbers: TestingNumber[]; updated_at: string | null; updated_by_email: string | null }

/**
 * Phones of Integra's own people (docs/AI-QUALITY-PLAN.md, step 3). They are answered like
 * everybody, but left out of the reports, and their messages stay on the dashboard instead of
 * going to a PIC. What they write to HR or report as misconduct is still forwarded
 * (PicForwardingService): there a colleague is the customer.
 */
@Injectable()
export class StaffNumbersService {
  private readonly logger = new Logger(StaffNumbersService.name);

  constructor(private readonly database: DatabaseService) {}

  async get(): Promise<StaffNumbers> {
    const row = (await this.database.query<{ value: { numbers?: TestingNumber[] }; updated_at: Date | string; email: string | null }>(
      'SELECT s.value, s.updated_at, a.email FROM app_settings s LEFT JOIN admin_users a ON a.id = s.updated_by WHERE s.key = $1', [STAFF_NUMBERS_KEY])).rows[0];
    return {
      numbers: row?.value.numbers ?? [],
      updated_at: row ? new Date(row.updated_at).toISOString() : null, updated_by_email: row?.email ?? null,
    };
  }

  async save(input: z.infer<typeof StaffNumbersSchema>, actorId: string | null): Promise<StaffNumbers> {
    // One phone once, however it was typed.
    const byDigits = new Map(input.numbers.map((entry) => [normaliseWaNumber(entry.wa_number), entry] as const).reverse());
    const digits = [...byDigits.keys()].reverse();
    const numbers = digits.map((key) => byDigits.get(key)!);
    await this.database.transaction(async (client) => {
      await client.query(
        `INSERT INTO app_settings(key, value, updated_by) VALUES ($1, $2, ${knownAdmin('$3')})
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [STAFF_NUMBERS_KEY, JSON.stringify({ numbers, digits }), actorId]);
      await client.query(
        `UPDATE contacts SET is_staff = NOT is_staff
         WHERE channel = 'whatsapp' AND is_staff <> (regexp_replace(split_part(external_id, '@', 1), '\\D', '', 'g') = ANY($1::text[]))`, [digits]);
    });
    logEvent(this.logger, 'warn', 'staff_numbers_changed', { numbers: numbers.length, actor: actorId });
    return this.get();
  }
}
