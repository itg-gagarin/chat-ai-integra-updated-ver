import { Module } from '@nestjs/common';
import { ClassifierModule } from '../classifier/classifier.module';
import { IntakeModule } from '../intake/intake.module';
import { LlmModule } from '../llm/llm.module';
import { PicModule } from '../pic/pic.module';
import { RagModule } from '../rag/rag.module';
import { RulesModule } from '../rules/rules.module';
import { AdminGuard } from '../rules/admin.guard';
import { PromptService } from '../prompt/prompt.service';
import { CategoryRouterService } from './category-router.service';
import { EmailTurnService } from './email-turn.service';
import { OutputValidatorService } from './output-validator.service';
import { OrchestratorService } from './orchestrator.service';
import { PlaygroundController } from './playground.controller';
import { PlaygroundSimulationService } from './playground-simulation.service';

@Module({
  imports: [ClassifierModule, IntakeModule, LlmModule, PicModule, RagModule, RulesModule],
  controllers: [PlaygroundController],
  providers: [CategoryRouterService, OutputValidatorService, EmailTurnService, OrchestratorService, PlaygroundSimulationService, AdminGuard],
  exports: [OrchestratorService],
})
export class OrchestratorModule {}
