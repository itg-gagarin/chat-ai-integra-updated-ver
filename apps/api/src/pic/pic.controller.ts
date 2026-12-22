import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ROUTING_KEY_PATTERN } from '@integra/shared';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { CategorySchema } from '../rules/rule-policy.schema';
import { ZodBody } from '../rules/zod-body.pipe';
import { CONTACT_SHARES, PIC_EMAIL_REQUIRED, PicRegistryService } from './pic-registry.service';

/** Exported so the spec can drive the exact schema the endpoint uses. */
export const CreateSchema = z.object({
  category: CategorySchema,
  /**
   * The desk this contact staffs. Defaults to the category — the general desk — so an unchanged
   * Settings form keeps producing exactly the contacts it always did. A Sales product desk is a
   * narrowing such as SALES_DOORS, and the service refuses a key outside its own category.
   */
  routing_key: z.string().trim().min(2).max(64).regex(ROUTING_KEY_PATTERN, 'routing_key must be UPPER_SNAKE_CASE').optional(),
  name: z.string().min(1).max(120),
  wa_number: z.string().min(1).max(32),
  /**
   * Required since 2026-10-22: forwards reach the PIC by email, so a PIC without one would never
   * receive anything. An empty string from the form counts as missing, and an update cannot clear it.
   */
  email: z.preprocess(
    (value) => (typeof value === 'string' && !value.trim() ? undefined : value),
    z.string({ required_error: PIC_EMAIL_REQUIRED, invalid_type_error: PIC_EMAIL_REQUIRED }).trim().max(254).email('email must be a valid address'),
  ),
  /** What the customer is given: number and email, number only, or email only (which needs an email). */
  contact_share: z.enum(CONTACT_SHARES).optional(),
  priority: z.number().int().nonnegative().default(100),
  active: z.boolean().default(true),
});
export const UpdateSchema = CreateSchema.partial().omit({ category: true });

/**
 * Admin CRUD for pic_contacts. Until this existed the table could only be seeded with hand-written
 * SQL, which made the PRD §8 single-PIC risk unmanageable in practice: nobody without database
 * access could swap a number when a PIC left or went on leave.
 *
 * Every role may read the directory, an account limited to departments only its own categories
 * (Tahap 4). Changing it is SUPER_ADMIN's (audit 2026-11-19): a PIC's email is where a customer's
 * lead is sent, so editing one is redirecting leads, and it sits with the other settings that
 * decide whether a message reaches anybody at all.
 */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/pic')
export class PicController {
  constructor(private readonly registry: PicRegistryService) {}

  @Get()
  async list(@Req() request: { user?: AuthPrincipal }) {
    const scope = scopeOf(request.user);
    const visible = (category: string) => scope.all || (scope.categories as readonly string[]).includes(category);
    const data = (await this.registry.list()).filter((row) => visible(row.category));
    const routing = Object.fromEntries(Object.entries(await this.registry.resolveAll()).filter(([category]) => visible(category)));
    // `destinations` is what lets Settings offer a picker instead of free text: it names every
    // desk a person may be assigned to, in business language, and flags the archived ones that
    // must stay visible as history without being offered for new work.
    return {
      data,
      routing,
      routing_keys: (await this.registry.listRoutingKeys()).filter((entry) => visible(entry.category)),
      destinations: (await this.registry.listDestinations()).filter((entry) => visible(entry.category)),
    };
  }

  /**
   * ZodBody rather than a bare `.parse`: a raw ZodError escapes as a 500, which tells the person
   * at the keyboard that the server broke when in fact their input did. The pipe turns it into a
   * 400 naming the offending field, matching how the service reports a cross-category key.
   */
  @Post()
  @Roles('SUPER_ADMIN')
  async create(@Body(new ZodBody(CreateSchema)) body: z.infer<typeof CreateSchema>) {
    return { data: await this.registry.create(body) };
  }

  // Suffixed like `:id/delete` below rather than left as a bare `POST :id`, which reads as
  // "create something under this id". Only GET and POST are used anywhere in this API.
  @Post(':id/update')
  @Roles('SUPER_ADMIN')
  async update(@Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodBody(UpdateSchema)) body: z.infer<typeof UpdateSchema>) {
    const updated = await this.registry.update(id, body);
    if (!updated) throw new NotFoundException(`PIC ${id} not found`);
    return { data: updated };
  }

  @Post(':id/delete')
  @Roles('SUPER_ADMIN')
  async remove(@Param('id', new ParseUUIDPipe()) id: string) {
    const removed = await this.registry.remove(id);
    if (!removed) throw new NotFoundException(`PIC ${id} not found`);
    return { data: removed };
  }
}
