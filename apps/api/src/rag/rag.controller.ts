import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { RagChainService } from './rag-chain.service';
import { AdminGuard } from '../rules/admin.guard';

@UseGuards(AdminGuard)
@Controller('api/v1/rag')
export class RagController {
  constructor(private readonly rag: RagChainService) {}
  @Post('search') search(@Body() body: { query: string; history?: string[]; chatbot_id?: string; category?: string; department?: string; top_k?: number; threshold?: number }) {
    const filter: Record<string, unknown> = { chatbot_code: body.chatbot_id ?? 'INTEGRA_DEFAULT', status: 'ACTIVE' };
    if (body.category) filter.category = body.category;
    if (body.department) filter.department = body.department;
    return this.rag.run(body.query, body.history ?? [], { filter, topK: body.top_k, minimumScore: body.threshold });
  }
}
