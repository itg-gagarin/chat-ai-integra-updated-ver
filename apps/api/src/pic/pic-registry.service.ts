import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { MESSAGE_CATEGORIES, ROUTING_KEY_PATTERN, type MessageCategory } from '@integra/shared';
import { PROJECT_DESK } from '../email/email-rules';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { CategoryCatalogService, type CatalogCategory } from '../rules/category-catalog.service';
import { categoryOfDesk, policyCategories } from '../rules/category-list';
import { RuleRegistryService } from '../rules/rule-registry.service';
import { HR_MISCONDUCT_DESK } from '../orchestrator/misconduct-report';

export interface PicContactRecord {
  /** Row id from pic_contacts, or a deterministic `rule:<key>:<number>` id for a YAML entry. */
  id: string;
  category: MessageCategory;
  /** The desk this contact staffs: a message category, or a SALES product narrowing. */
  routing_key: string;
  name: string;
  wa_number: string;
  /**
   * Where forwards are delivered (2026-10-22), and given to the customer with the number per
   * `contact_share`. Required for new and edited PICs; a row from before may still lack it, and
   * is then passed over by the forward chain.
   */
  email?: string | null;
  /** Which details the customer is given (migration 017). Absent means `both`. */
  contact_share?: ContactShare;
  priority: number;
  active: boolean;
  source: 'database' | 'rule';
  /** The account this PIC signs in with (migration 043). In `list` only. */
  login_id?: string | null;
}

/** both: number, plus the email when there is one. whatsapp: number only. email: email only. */
export const CONTACT_SHARES = ['both', 'whatsapp', 'email'] as const;
export type ContactShare = (typeof CONTACT_SHARES)[number];

/** A person's place on one team. */
export const TEAM_ROLES = ['main', 'backup', 'on', 'off'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export interface PersonInput {
  /** The rows this person has now; empty for a new PIC. */
  ids: string[];
  name: string; wa_number: string; email: string; contact_share: ContactShare;
  /** Without a role a team stays as it is, and a new one puts the person last in line. */
  teams: Array<{ routing_key: string; role?: TeamRole }>;
}

/** Told, in the same transaction, which logins' PICs changed teams. */
export type LoginSync = (client: PoolClient, loginId: string) => Promise<void>;

const REMOVE_SQL = 'UPDATE pic_contacts SET removed_at = now(), active = false, updated_at = now() WHERE id = ANY($1::uuid[]) AND removed_at IS NULL';

const EMAIL_ONLY_NEEDS_EMAIL = '"Email saja" butuh email PIC. Isi email dulu, atau pilih kirim nomor WhatsApp.';
export const PIC_EMAIL_REQUIRED = 'Email PIC wajib diisi: pesan pelanggan diteruskan ke PIC lewat email.';

/** Shape of a validated pic.yaml document (kind PIC_REGISTRY). */
interface PicRegistryDocument {
  pic?: {
    contacts?: Record<string, Array<{ name?: string; wa_number?: string; priority?: number; active?: boolean }>>;
  };
}

/** The slice of product-routing.yaml the Settings picker needs to name its options. */
interface ProductRoutingDocument {
  product_routing?: {
    enabled?: boolean;
    groups?: Array<{ code: string; label: string; routing_key: string; active: boolean }>;
  };
}

/** One option in the "destination team" picker. */
export interface PicDestination {
  routing_key: string;
  category: MessageCategory;
  /** The product group's stable code, or null for a general category desk. */
  product_code: string | null;
  /** What a business user calls it. */
  label: string;
  /** `misconduct`: the confidential HR desk, while reports of misconduct still go there (HR_MISCONDUCT). */
  kind: 'general' | 'product' | 'project' | 'misconduct' | 'archived' | 'unknown';
  /** False for an archived or unrecognised desk: still shown, never offered for new work. */
  assignable: boolean;
  usable_pic_count: number;
}

/** Business-facing names for the built-in general desks. A category added later goes by its own name. */
const GENERAL_DESK_LABEL: Readonly<Record<string, string>> = {
  SALES: 'Sales Umum',
  HR: 'HRD',
  SUPPLIER: 'Purchasing',
  JOB: 'Rekrutmen',
  EXIM: 'Ekspor–Impor',
  OTHERS: 'Umum / Lain-lain',
};

const SELECT_ACTIVE_BY_ROUTING_KEY = `
  SELECT id, category, routing_key, name, wa_number, email, contact_share, priority, active
  FROM pic_contacts
  WHERE routing_key = $1 AND active
  ORDER BY priority ASC, name ASC
`;

/** Placeholder shapes that must never be dialled: +62XXXXXXXXXX, +62YYYYYYYYYY and friends. */
const PLACEHOLDER_NUMBER = /(x{3,}|y{3,}|n{3,}|\bnomor\b|\btbd\b)/i;
const MIN_DIGITS = 8;

/**
 * A number is usable only if it survives both checks. A registry row that still holds a template
 * value is treated as INACTIVE rather than dialled: forwarding then fails loudly and the message
 * is retried, instead of a customer's message being sent to whatever that string resolves to.
 */
export function isUsableWaNumber(waNumber: string | null | undefined): boolean {
  if (!waNumber) return false;
  if (PLACEHOLDER_NUMBER.test(waNumber)) return false;
  return waNumber.replace(/\D/g, '').length >= MIN_DIGITS;
}

/**
 * The message category a routing key belongs to: `SALES_DOORS` -> `SALES`, and `INTERNAL_AUDIT`
 * stays itself. Only a key's known prefix counts, so the codes that exist have to be given.
 */
export function categoryOfRoutingKey(routingKey: string, codes: readonly string[] = MESSAGE_CATEGORIES): MessageCategory | null {
  return categoryOfDesk(routingKey, codes);
}

async function syncLogins(client: PoolClient, rows: ReadonlyArray<{ login_id: string | null }>, sync?: LoginSync) {
  for (const id of new Set(rows.map((row) => row.login_id))) if (id) await sync?.(client, id);
}

@Injectable()
export class PicRegistryService {
  private readonly logger = new Logger(PicRegistryService.name);

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly rules?: RuleRegistryService,
    @Optional() private readonly catalog?: CategoryCatalogService,
  ) {}

  /** Every category a PIC can belong to, drafts and retired ones included. */
  private async categories(): Promise<CatalogCategory[]> {
    return this.catalog ? this.catalog.list() : policyCategories(this.rules?.getPolicy('CATEGORY_POLICY')).map((entry) => ({ ...entry, status: 'live' as const }));
  }

  /**
   * The delivery chain for one desk: active PICs, cheapest priority first.
   *
   * This is a fallback chain, not a broadcast — the caller sends to the first entry and only
   * moves down the list when that number is unreachable. An inactive PIC is simply absent from
   * the chain, so the next priority takes over (PRD §8, single-PIC risk).
   *
   * pic_contacts is the source of truth. rule/pic.yaml is consulted only when the table holds
   * nothing for a desk that is itself a message category, so a category is never silently
   * undeliverable before seeding. A product desk has no YAML fallback by design: an unstaffed
   * product desk must fall back to the general Sales desk, which is the router's job, not a
   * placeholder's.
   */
  async resolveChainByKey(routingKey: string): Promise<PicContactRecord[]> {
    const fromDatabase = await this.fromDatabase(routingKey);
    if (fromDatabase.length) return fromDatabase;
    const category = categoryOfRoutingKey(routingKey);
    if (!category || category !== routingKey) return [];
    const fromRules = this.fromRules(category);
    if (fromRules.length) {
      this.logger.warn(`pic_contacts has no active PIC for ${routingKey}; falling back to rule/pic.yaml (${fromRules.length} entr${fromRules.length === 1 ? 'y' : 'ies'})`);
    }
    return fromRules;
  }

  /**
   * Unchanged entry point for category routing. Migration 008 backfilled routing_key from
   * category, so for the six categories this returns exactly the rows it always did.
   */
  resolveChain(category: MessageCategory): Promise<PicContactRecord[]> {
    return this.resolveChainByKey(category);
  }

  /** The PIC a message goes to first. Null when the desk has no reachable PIC at all. */
  async resolve(category: MessageCategory): Promise<PicContactRecord | null> {
    return (await this.resolveChain(category))[0] ?? null;
  }

  async resolveByKey(routingKey: string): Promise<PicContactRecord | null> {
    return (await this.resolveChainByKey(routingKey))[0] ?? null;
  }

  /**
   * One PIC by id, if still active and dialable. Used to point a customer's follow-up back at the
   * person whose contact they were already given, rather than at whoever heads the desk today.
   */
  async findById(id: string): Promise<PicContactRecord | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    try {
      const result = await this.database.query<{ id: string; category: MessageCategory; routing_key: string; name: string; wa_number: string; email: string | null; contact_share: ContactShare; priority: number; active: boolean }>(
        `SELECT id, category, routing_key, name, wa_number, email, contact_share, priority, active FROM pic_contacts WHERE id = $1 AND active`,
        [id],
      );
      const row = result.rows[0];
      if (!row || !isUsableWaNumber(row.wa_number)) return null;
      return { ...row, priority: Number(row.priority), source: 'database' };
    } catch (error) {
      this.logger.error(`pic_contacts lookup failed for ${id}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Whether only this category's own PICs may receive its messages. Either source saying yes is
   * enough: the table outlives a rollback, and the running policy covers a table not yet updated.
   * A table that cannot be read throws, and the job is retried, rather than guess "no".
   */
  async isConfidential(category: MessageCategory): Promise<boolean> {
    const live = this.rules?.getPolicy<{ routing?: { rules?: Array<{ category?: string; confidential?: boolean }> } }>('EXECUTABLE')
      ?.routing?.rules?.find((rule) => rule.category === category)?.confidential === true;
    if (live) return true;
    const row = (await this.database.query<{ confidential: boolean }>('SELECT confidential FROM message_categories WHERE code = $1', [category])).rows[0];
    return row?.confidential === true;
  }

  async resolveAll(): Promise<Record<MessageCategory, PicContactRecord[]>> {
    const entries = await Promise.all((await this.categories()).map(async ({ code: category }) => [category, await this.resolveChain(category)] as const));
    return Object.fromEntries(entries) as Record<MessageCategory, PicContactRecord[]>;
  }

  /** Every desk that currently has at least one active, dialable PIC. Used by the Rule Editor. */
  async listRoutingKeys(): Promise<Array<{ routing_key: string; category: MessageCategory; usable_count: number }>> {
    const result = await this.database.query<{ routing_key: string; category: MessageCategory; wa_number: string; active: boolean }>(
      `SELECT routing_key, category, wa_number, active FROM pic_contacts WHERE removed_at IS NULL`,
    );
    const byKey = new Map<string, { routing_key: string; category: MessageCategory; usable_count: number }>();
    for (const row of result.rows) {
      const entry = byKey.get(row.routing_key) ?? { routing_key: row.routing_key, category: row.category, usable_count: 0 };
      if (row.active && isUsableWaNumber(row.wa_number)) entry.usable_count += 1;
      byKey.set(row.routing_key, entry);
    }
    return [...byKey.values()].sort((left, right) => left.routing_key.localeCompare(right.routing_key));
  }

  /**
   * The desks a person may be assigned to, named the way a business user would name them.
   *
   * This is what turns the Settings form from a free-text box into a picker. It merges three
   * sources so the list is both complete and honest:
   *
   *   - every category, as its own general desk, a drafted one included so it can be staffed
   *     before it goes live;
   *   - HR_MISCONDUCT, the confidential HR desk for the reports of misconduct that are HR's;
   *   - every ACTIVE product group in the published policy, labelled with its business name;
   *   - any desk that already has a PIC on it, even if its product group was since archived —
   *     those rows are history and must stay visible, but they are not offered for new work.
   *
   * `assignable` is the flag the form uses: archived and unrecognised desks come back `false`.
   */
  async listDestinations(): Promise<PicDestination[]> {
    const groups = this.rules?.getPolicy<ProductRoutingDocument>('PRODUCT_ROUTING')?.product_routing;
    const staffed = await this.listRoutingKeys();
    const counts = new Map(staffed.map((entry) => [entry.routing_key, entry.usable_count]));
    const destinations = new Map<string, PicDestination>();

    const categories = await this.categories();
    const codes = categories.map((entry) => entry.code);
    for (const { code: category, label, active, status } of categories) {
      destinations.set(category, {
        routing_key: category, category, product_code: null,
        label: status === 'draft' ? `${label} (belum dipublikasikan)` : GENERAL_DESK_LABEL[category] ?? label,
        kind: active ? 'general' : 'archived', assignable: active, usable_pic_count: counts.get(category) ?? 0,
      });
    }

    // HR's reports of misconduct (2026-12-11). Routed by code, not by policy, so the desk is offered
    // without a product group. Internal Audit's reports need no desk here: its own PICs receive them.
    const { routing_key: hrDesk, category: hr } = HR_MISCONDUCT_DESK;
    destinations.set(hrDesk, {
      routing_key: hrDesk, category: hr, product_code: null,
      label: 'Laporan pelanggaran (HRD)', kind: 'misconduct', assignable: true,
      usable_pic_count: counts.get(hrDesk) ?? 0,
    });

    // Email enquiries for a building project (Email rules). Without a PIC the general Sales one has them.
    if (codes.includes('SALES')) destinations.set(PROJECT_DESK, {
      routing_key: PROJECT_DESK, category: 'SALES', product_code: null, label: 'Proyek (dari email)', kind: 'project', assignable: true,
      usable_pic_count: counts.get(PROJECT_DESK) ?? 0,
    });

    for (const group of groups?.groups ?? []) {
      const category = categoryOfRoutingKey(group.routing_key, codes);
      if (!category) continue;
      destinations.set(group.routing_key, {
        routing_key: group.routing_key, category, product_code: group.code, label: group.label,
        kind: group.active ? 'product' : 'archived',
        // Product routing being switched off does not un-assign anyone, but it does stop new
        // product desks from being offered — they would receive nothing.
        assignable: group.active && groups?.enabled !== false,
        usable_pic_count: counts.get(group.routing_key) ?? 0,
      });
    }

    for (const entry of staffed) {
      if (destinations.has(entry.routing_key)) continue;
      destinations.set(entry.routing_key, {
        routing_key: entry.routing_key, category: entry.category, product_code: null,
        label: entry.routing_key, kind: 'unknown', assignable: false, usable_pic_count: entry.usable_count,
      });
    }

    return [...destinations.values()].sort((left, right) =>
      left.category.localeCompare(right.category) || left.routing_key.localeCompare(right.routing_key));
  }

  private async fromDatabase(routingKey: string): Promise<PicContactRecord[]> {
    try {
      const result = await this.database.query<{ id: string; category: MessageCategory; routing_key: string; name: string; wa_number: string; email: string | null; contact_share: ContactShare; priority: number; active: boolean }>(
        SELECT_ACTIVE_BY_ROUTING_KEY, [routingKey],
      );
      return result.rows
        .filter((row) => this.usable(row.wa_number, row.name, routingKey))
        .map((row) => ({ ...row, priority: Number(row.priority), source: 'database' as const }));
    } catch (error) {
      // A registry lookup must not be the reason a message is lost; fall through to the rules.
      this.logger.error(`pic_contacts lookup failed for ${routingKey}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private usable(waNumber: string | null | undefined, name: string, routingKey: string): boolean {
    if (isUsableWaNumber(waNumber)) return true;
    this.logger.warn(`PIC "${name}" for ${routingKey} has a placeholder or malformed number and is treated as inactive; seed a real number in Settings`);
    return false;
  }

  // --- admin CRUD (Settings page) ----------------------------------------------------------

  /** Every row, including inactive and placeholder ones — the admin has to be able to fix them. */
  async list(): Promise<Array<PicContactRecord & { usable: boolean }>> {
    const result = await this.database.query<{ id: string; category: MessageCategory; routing_key: string; name: string; wa_number: string; email: string | null; contact_share: ContactShare; priority: number; active: boolean; login_id: string | null }>(
      `SELECT id, category, routing_key, name, wa_number, email, contact_share, priority, active, login_id FROM pic_contacts WHERE removed_at IS NULL ORDER BY category ASC, routing_key ASC, priority ASC, name ASC`,
    );
    return result.rows.map((row) => ({
      ...row, priority: Number(row.priority), source: 'database' as const, usable: row.active && isUsableWaNumber(row.wa_number),
    }));
  }

  /**
   * `routing_key` defaults to the category, which is what makes an unchanged Settings form keep
   * producing general-desk contacts exactly as before.
   */
  async create(input: { category: MessageCategory; routing_key?: string; name: string; wa_number: string; email?: string | null; contact_share?: ContactShare; priority?: number; active?: boolean }) {
    const routingKey = this.validateRoutingKey(input.routing_key ?? input.category, input.category);
    if (!input.email?.trim()) throw new BadRequestException(PIC_EMAIL_REQUIRED);
    const result = await this.write(() => this.database.query<{ id: string }>(
      `INSERT INTO pic_contacts(category, routing_key, name, wa_number, email, contact_share, priority, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [input.category, routingKey, input.name, input.wa_number, input.email ?? null, input.contact_share ?? 'both', input.priority ?? 100, input.active ?? true],
    ));
    return result.rows[0]!;
  }

  /**
   * `email` is the one field that can be cleared, so it cannot ride the COALESCE the others use:
   * undefined leaves it alone, null removes it, a string replaces it.
   */
  async update(id: string, patch: { routing_key?: string; name?: string; wa_number?: string; email?: string | null; contact_share?: ContactShare; priority?: number; active?: boolean }) {
    if (patch.email !== undefined && !patch.email?.trim()) throw new BadRequestException(PIC_EMAIL_REQUIRED);
    if (patch.routing_key !== undefined) {
      const current = await this.database.query<{ category: MessageCategory }>(`SELECT category FROM pic_contacts WHERE id = $1 AND removed_at IS NULL`, [id]);
      if (!current.rows[0]) return null;
      this.validateRoutingKey(patch.routing_key, current.rows[0].category);
    }
    const result = await this.write(() => this.database.query<{ id: string }>(
      `UPDATE pic_contacts SET
         routing_key = COALESCE($2, routing_key),
         name = COALESCE($3, name),
         wa_number = COALESCE($4, wa_number),
         priority = COALESCE($5, priority),
         active = COALESCE($6, active),
         email = CASE WHEN $7::boolean THEN $8 ELSE email END,
         contact_share = COALESCE($9, contact_share),
         updated_at = now()
       WHERE id = $1 AND removed_at IS NULL RETURNING id`,
      [
        id, patch.routing_key ?? null, patch.name ?? null, patch.wa_number ?? null, patch.priority ?? null, patch.active ?? null,
        patch.email !== undefined, patch.email ?? null, patch.contact_share ?? null,
      ],
    ));
    return result.rows[0] ?? null;
  }

  /** Off the team for good. The row stays, unseen, as the name in conversations this PIC received. */
  async remove(id: string) {
    const result = await this.database.query<{ id: string }>(`${REMOVE_SQL} RETURNING id`, [[id]]);
    return result.rows[0] ?? null;
  }

  /** A person off every team in `ids`. All or nothing. */
  async removePerson(ids: string[], sync?: LoginSync) {
    await this.database.transaction(async (client) => {
      const removed = await client.query<{ login_id: string | null }>(`${REMOVE_SQL} RETURNING login_id`, [ids]);
      if (removed.rowCount !== ids.length) throw new NotFoundException('PIC ini sudah berubah. Muat ulang halaman.');
      await syncLogins(client, removed.rows, sync);
    });
    return { ids };
  }

  /**
   * One person and all the teams they are on, saved together. `pic_contacts` keeps a row per team,
   * which is what routing reads; `ids` are the rows the person has now. A team left out is taken off
   * them, a new one is added, and the name, number and email are the same on every team.
   */
  async savePerson(input: PersonInput, sync?: LoginSync): Promise<{ ids: string[] }> {
    const destinations = new Map((await this.listDestinations()).map((desk) => [desk.routing_key, desk]));
    return this.write(() => this.database.transaction(async (client) => {
      const current = (await client.query<{ id: string; routing_key: string; login_id: string | null }>(
        'SELECT id, routing_key, login_id FROM pic_contacts WHERE id = ANY($1::uuid[]) AND removed_at IS NULL FOR UPDATE', [input.ids])).rows;
      if (current.length !== input.ids.length) throw new NotFoundException('PIC ini sudah berubah. Muat ulang halaman.');
      const kept = new Map(current.map((row) => [row.routing_key, row.id]));
      const dropped = current.filter((row) => !input.teams.some((team) => team.routing_key === row.routing_key));
      if (dropped.length) await client.query(REMOVE_SQL, [dropped.map((row) => row.id)]);

      const login = current.find((row) => row.login_id)?.login_id ?? null;
      const ids: string[] = [];
      for (const { routing_key: key, role } of input.teams) {
        let id = kept.get(key);
        const desk = destinations.get(key);
        const person = [input.name, input.wa_number, input.email, input.contact_share];
        if (id) {
          await client.query('UPDATE pic_contacts SET name = $2, wa_number = $3, email = $4, contact_share = $5, updated_at = now() WHERE id = $1', [id, ...person]);
        } else {
          if (!desk?.assignable) throw new BadRequestException(`Tim ${key} tidak bisa dipilih.`);
          // Last in line; the role below moves it when it should come first.
          id = (await client.query<{ id: string }>(
            `INSERT INTO pic_contacts(name, wa_number, email, contact_share, category, routing_key, login_id, active, priority)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true, (SELECT COALESCE(max(priority) + 10, 10) FROM pic_contacts WHERE routing_key = $6 AND removed_at IS NULL)) RETURNING id`,
            [...person, desk.category, key, login])).rows[0]!.id;
        }
        if (role) await this.setRole(client, id, key, role);
        ids.push(id);
      }
      await syncLogins(client, current, sync);
      return { ids };
    }));
  }

  /** `on` switches a PIC on in the place they have; `main` and `backup` also move them. */
  private async setRole(client: PoolClient, id: string, key: string, role: TeamRole) {
    await client.query('UPDATE pic_contacts SET active = $2, updated_at = now() WHERE id = $1', [id, role !== 'off']);
    if (role !== 'main' && role !== 'backup') return;
    const others = `routing_key = $2 AND id <> $1 AND removed_at IS NULL`;
    if (role === 'main') {
      // Room before the first one, since an order cannot go below 0.
      await client.query(`UPDATE pic_contacts SET priority = priority + 10 WHERE ${others}
        AND EXISTS (SELECT 1 FROM pic_contacts WHERE ${others} AND priority = 0)`, [id, key]);
      await client.query(`UPDATE pic_contacts SET priority = LEAST(priority, (SELECT min(priority) - 1 FROM pic_contacts WHERE ${others})) WHERE id = $1`, [id, key]);
    } else {
      await client.query(`UPDATE pic_contacts SET priority = GREATEST(priority, (SELECT max(priority) + 10 FROM pic_contacts WHERE ${others} AND active)) WHERE id = $1`, [id, key]);
    }
  }

  /**
   * The two refusals the database can still raise once the input has passed validation, in words
   * the person at the Settings form can act on. Left raw they surface as a 500, which reads as
   * "the server broke" when the fix is simply a different number.
   */
  private async write<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23503') throw new BadRequestException('Kategori ini belum ada. Tambahkan dulu di Category routing lalu simpan draft-nya.');
      if (code === '23505') throw new ConflictException('Nomor WhatsApp ini sudah terdaftar di tim tujuan yang sama.');
      // Clearing the email of a PIC set to share it alone, or choosing email-only without one.
      if (code === '23514' && (error as { constraint?: string }).constraint === 'pic_contacts_email_share_needs_email') {
        throw new BadRequestException(EMAIL_ONLY_NEEDS_EMAIL);
      }
      if (code === '23514') throw new BadRequestException('Data PIC ditolak database. Periksa format email dan tim tujuan.');
      throw error;
    }
  }

  /**
   * A desk always belongs to its own category. Mirrors the CHECK constraint added in migration
   * 008 so the API rejects it with a readable message instead of surfacing a Postgres error.
   */
  private validateRoutingKey(routingKey: string, category: MessageCategory): string {
    // BadRequest, not a bare Error: a cross-category key is the caller getting it wrong, and a 500
    // would tell the person at the keyboard that the server broke when in fact their input did.
    // This mirrors the CHECK constraint added in migration 008 so the message arrives readable
    // instead of as a raw Postgres violation.
    if (!ROUTING_KEY_PATTERN.test(routingKey)) {
      throw new BadRequestException(`Tujuan "${routingKey}" harus HURUF_BESAR_SNAKE_CASE.`);
    }
    if (routingKey !== category && !routingKey.startsWith(`${category}_`)) {
      throw new BadRequestException(
        `Tujuan "${routingKey}" tidak boleh dipakai untuk kategori ${category}. `
        + `Gunakan "${category}" atau tujuan yang diawali "${category}_".`,
      );
    }
    return routingKey;
  }

  private fromRules(category: MessageCategory): PicContactRecord[] {
    const contacts = this.rules?.getPolicy<PicRegistryDocument>('PIC_REGISTRY')?.pic?.contacts?.[category];
    if (!contacts?.length) return [];
    return contacts
      .filter((entry) => entry.active !== false && this.usable(entry.wa_number, entry.name ?? category, category))
      .map((entry) => ({
        id: `rule:${category}:${entry.wa_number}`,
        category,
        routing_key: category,
        name: entry.name ?? category,
        wa_number: entry.wa_number!,
        priority: entry.priority ?? 100,
        active: true,
        source: 'rule' as const,
      }))
      .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  }
}
