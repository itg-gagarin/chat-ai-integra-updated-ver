import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminGuard } from './admin.guard';
import { CategoryCatalogService } from './category-catalog.service';

/**
 * The names behind the category codes, for every screen that shows or picks one. Every signed-in
 * role reads it: it holds names only. Categories are edited in the rule policy, not here.
 */
@UseGuards(AdminGuard)
@Controller('api/v1/categories')
export class CategoriesController {
  constructor(private readonly catalog: CategoryCatalogService) {}

  @Get()
  async list() { return { data: await this.catalog.list() }; }
}
