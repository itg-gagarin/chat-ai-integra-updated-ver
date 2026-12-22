import { BadRequestException, Body, Controller, Get, Optional, Param, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { KNOWLEDGE_CATEGORIES } from '@integra/shared';
import type { AuthPrincipal } from '../auth/auth-token.service';
import { scopeOf } from '../auth/departments';
import { KNOWLEDGE_WRITE_ROLES, Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { AdminGuard } from '../rules/admin.guard';
import { CategoryCatalogService } from '../rules/category-catalog.service';
import { CategorySchema } from '../rules/rule-policy.schema';
import { ZodBody } from '../rules/zod-body.pipe';
import { assertDepartmentWritable } from './knowledge-scope';
import { KnowledgeService } from './knowledge.service';

/** AdminGuard resolves the caller onto `user`; the machine principal never reaches a @Roles route. */
interface PrincipalRequest { user?: AuthPrincipal }

/**
 * Relabelling an existing document. Every field is optional so the form can send only what
 * changed, and an explicit `null` clears a label — which is how a mistagged document is untagged
 * again. The department is GENERAL or a category that exists; the enums are the same vocabulary the retrieval filter uses, so a typo cannot produce a
 * document that no filter will ever match.
 */
const LabelsSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  category: z.enum(KNOWLEDGE_CATEGORIES).nullable().optional(),
  department: CategorySchema.nullable().optional(),
  language: z.enum(['id', 'en', 'zh']).nullable().optional(),
});

@UseGuards(AdminGuard, RolesGuard)
@Controller('api/v1/knowledge')
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService, @Optional() private readonly catalog?: CategoryCatalogService) {}

  /** GENERAL, or any category but OTHERS. Checked here because categories are editable. */
  private async assertDepartmentExists(department: string | null | undefined): Promise<void> {
    if (!department || department === 'GENERAL' || !this.catalog) return;
    if (department === 'OTHERS' || !(await this.catalog.codes()).includes(department)) {
      throw new BadRequestException(`Unknown department: ${department}`);
    }
  }
  // --- reading: every role, within its departments plus GENERAL (Tahap 4) -------------------

  @Get() async list(@Req() request: PrincipalRequest) { return { data: await this.knowledge.list(scopeOf(request.user)) }; }

  @Get(':id/chunks')
  async chunks(@Param('id') id: string, @Req() request: PrincipalRequest) {
    await this.knowledge.assertReadable(id, scopeOf(request.user));
    return { data: await this.knowledge.chunks(id) };
  }

  @Get(':id/download-url')
  async signedUrl(@Param('id') id: string, @Req() request: PrincipalRequest) {
    await this.knowledge.assertReadable(id, scopeOf(request.user));
    return { data: await this.knowledge.signedUrl(id) };
  }

  // --- adding and relabelling: SUPER_ADMIN and KNOWLEDGE_EDITOR -----------------------------
  //
  // What the assistant knows is what it tells customers, so changing it is not every role's
  // (audit 2026-11-19). Until then these handlers had no @Roles at all, and a VIEWER token or the
  // worker's service token could upload a document the bot would quote the moment it was Ready.

  @Post('upload')
  @Roles(...KNOWLEDGE_WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File, @Body() body: Record<string, string>, @Req() request: PrincipalRequest) {
    // Checked before anything is stored, so a refused upload leaves no file behind.
    assertDepartmentWritable(body?.department, scopeOf(request.user));
    return this.assertDepartmentExists(body?.department)
      // Who uploaded it is the signed-in person, never whatever the form claims.
      .then(() => this.knowledge.upload(file, { ...body, uploaded_by: request.user?.email }));
  }

  /** The worker calls this with the service token, which has no department limit. */
  @Post(':id/process')
  @Roles(...KNOWLEDGE_WRITE_ROLES)
  async process(@Param('id') id: string, @Req() request: PrincipalRequest) {
    await this.knowledge.assertWritable(id, scopeOf(request.user));
    return this.knowledge.process(id);
  }

  @Post(':id/retry')
  @Roles(...KNOWLEDGE_WRITE_ROLES)
  async retry(@Param('id') id: string, @Req() request: PrincipalRequest) {
    await this.knowledge.assertWritable(id, scopeOf(request.user));
    return this.knowledge.retry(id);
  }

  /**
   * Change a stored document's labels. Queues a reindex when a filterable label moved. A new
   * department must be one of the caller's too, so a document cannot be moved out of reach.
   */
  @Post(':id/labels')
  @Roles(...KNOWLEDGE_WRITE_ROLES)
  async updateLabels(@Param('id') id: string, @Body(new ZodBody(LabelsSchema)) body: z.infer<typeof LabelsSchema>, @Req() request: PrincipalRequest) {
    const scope = scopeOf(request.user);
    await this.knowledge.assertWritable(id, scope);
    if (body.department !== undefined) assertDepartmentWritable(body.department, scope);
    await this.assertDepartmentExists(body.department);
    return this.knowledge.updateLabels(id, body);
  }

  /** Re-extract and re-embed so every chunk carries the document's current labels. */
  @Post(':id/reindex')
  @Roles(...KNOWLEDGE_WRITE_ROLES)
  async reindex(@Param('id') id: string, @Req() request: PrincipalRequest) {
    await this.knowledge.assertWritable(id, scopeOf(request.user));
    return this.knowledge.reindex(id);
  }

  // --- taking a document out of use: SUPER_ADMIN only --------------------------------------
  //
  // Uploading and relabelling are additive: a wrong label is fixed by editing it again. These
  // three are not. The first two change what the assistant knows the moment they run, and the
  // third destroys the stored file. So they sit with testing mode and policy publication rather
  // than with the rest of this controller, and a KNOWLEDGE_EDITOR token cannot reach them from
  // curl either — hiding the buttons in React would not have closed that.
  //
  // A super admin has no department limit, so these need no scope check. The ones above do: an
  // account limited to departments changes only its own departments' documents, never GENERAL
  // or an unlabelled one, and cannot move a document out of its departments (Tahap 4).

  /** Purges the embeddings and keeps the file, so the document can be brought back. */
  @Post(':id/archive')
  @Roles('SUPER_ADMIN')
  archive(@Param('id') id: string, @Req() request: PrincipalRequest) {
    return this.knowledge.archive(id, request.user?.email ?? null);
  }

  @Post(':id/restore')
  @Roles('SUPER_ADMIN')
  restore(@Param('id') id: string) { return this.knowledge.restore(id); }

  /**
   * Deletes the document, its chunks, its vectors and its stored file. Not reversible.
   *
   * `POST :id/delete` rather than `DELETE :id`: this API speaks only GET and POST, so nothing in
   * front of it needs to be told to pass other methods through. It matches the PIC registry, which
   * has removed a row this way since it was written.
   */
  @Post(':id/delete')
  @Roles('SUPER_ADMIN')
  remove(@Param('id') id: string, @Req() request: PrincipalRequest) {
    return this.knowledge.remove(id, request.user?.email ?? null);
  }
}
