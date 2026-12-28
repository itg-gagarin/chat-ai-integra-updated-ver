import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ROUTING_KEY_PATTERN } from '@integra/shared';
import { AdminUsersService } from '../admin-users/admin-users.service';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { assertDepartment, scopeOf } from '../auth/departments';
import { DEPARTMENT_SETTINGS_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { CategorySchema } from '../rules/rule-policy.schema';
import { ZodBody } from '../rules/zod-body.pipe';
import { CONTACT_SHARES, PIC_EMAIL_REQUIRED, PicRegistryService, TEAM_ROLES, type LoginSync } from './pic-registry.service';

interface PrincipalRequest { user?: AuthPrincipal }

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
const Ids = z.array(z.string().uuid()).max(100).refine((ids) => new Set(ids).size === ids.length, 'ids must be different');
export const PersonSchema = CreateSchema.pick({ name: true, wa_number: true, email: true }).extend({
  ids: Ids.default([]),
  contact_share: z.enum(CONTACT_SHARES).default('both'),
  teams: z.array(z.object({ routing_key: z.string().min(2).max(64).regex(ROUTING_KEY_PATTERN), role: z.enum(TEAM_ROLES).optional() }))
    .min(1, 'Pilih minimal satu tim.').max(100)
    .refine((teams) => new Set(teams.map((team) => team.routing_key)).size === teams.length, 'a team can be chosen once'),
});
const RemovePersonSchema = z.object({ ids: Ids.refine((ids) => ids.length > 0) });

/**
 * Admin CRUD for pic_contacts. Until this existed the table could only be seeded with hand-written
 * SQL, which made the PRD §8 single-PIC risk unmanageable in practice: nobody without database
 * access could swap a number when a PIC left or went on leave.
 *
 * Every role may read the directory, an account limited to departments only its own categories
 * (Tahap 4). Changing it redirects customers' leads, so it is SUPER_ADMIN's, and a department
 * admin's for the PICs of its own departments (2026-12-23).
 */
@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/pic')
export class PicController {
  constructor(private readonly registry: PicRegistryService, private readonly users: AdminUsersService) {}

  /** A PIC's login sees the teams they are on, so it changes in the same transaction. */
  private follow(request: PrincipalRequest): LoginSync {
    return (client, loginId) => this.users.followPic(client, loginId, request.user!);
  }

  @Get()
  async list(@Req() request: PrincipalRequest) {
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
  @Roles(...DEPARTMENT_SETTINGS_ROLES)
  async create(@Req() request: PrincipalRequest, @Body(new ZodBody(CreateSchema)) body: z.infer<typeof CreateSchema>) {
    assertDepartment(request.user, body.category);
    return { data: await this.registry.create(body) };
  }

  /** One person on one or more teams, of any category the caller may change. Before `:id/…`, or `people` reads as an id. */
  @Post('people')
  @Roles(...DEPARTMENT_SETTINGS_ROLES)
  async savePerson(@Req() request: PrincipalRequest, @Body(new ZodBody(PersonSchema)) body: z.infer<typeof PersonSchema>) {
    await this.assertAllOwn(request, body.ids);
    const desks = new Map((await this.registry.listDestinations()).map((desk) => [desk.routing_key, desk.category]));
    for (const { routing_key: key } of body.teams) {
      const category = desks.get(key);
      if (!category) throw new BadRequestException(`Tim ${key} tidak dikenal.`);
      assertDepartment(request.user, category);
    }
    return { data: await this.registry.savePerson(body, this.follow(request)) };
  }

  @Post('people/delete')
  @Roles(...DEPARTMENT_SETTINGS_ROLES)
  async removePerson(@Req() request: PrincipalRequest, @Body(new ZodBody(RemovePersonSchema)) body: z.infer<typeof RemovePersonSchema>) {
    await this.assertAllOwn(request, body.ids);
    return { data: await this.registry.removePerson(body.ids, this.follow(request)) };
  }

  // Suffixed like `:id/delete` below rather than left as a bare `POST :id`, which reads as
  // "create something under this id". Only GET and POST are used anywhere in this API.
  @Post(':id/update')
  @Roles(...DEPARTMENT_SETTINGS_ROLES)
  async update(@Req() request: PrincipalRequest, @Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodBody(UpdateSchema)) body: z.infer<typeof UpdateSchema>) {
    const pic = await this.assertOwn(request, id);
    if (body.routing_key && pic.login_id) throw new BadRequestException('PIC ini punya akun. Ubah timnya dari formulir PIC.');
    const updated = await this.registry.update(id, body);
    if (!updated) throw new NotFoundException(`PIC ${id} not found`);
    return { data: updated };
  }

  @Post(':id/delete')
  @Roles(...DEPARTMENT_SETTINGS_ROLES)
  async remove(@Req() request: PrincipalRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const pic = await this.assertOwn(request, id);
    if (pic.login_id) return { data: await this.registry.removePerson([id], this.follow(request)) };
    const removed = await this.registry.remove(id);
    if (!removed) throw new NotFoundException(`PIC ${id} not found`);
    return { data: removed };
  }

  private async assertOwn(request: PrincipalRequest, id: string) {
    return (await this.assertAllOwn(request, [id]))[0]!;
  }

  private async assertAllOwn(request: PrincipalRequest, ids: readonly string[]) {
    if (!ids.length) return [];
    const pics = new Map((await this.registry.list()).map((row) => [row.id, row]));
    return ids.map((id) => {
      const pic = pics.get(id);
      if (!pic) throw new NotFoundException(`PIC ${id} not found`);
      assertDepartment(request.user, pic.category);
      return pic;
    });
  }
}
