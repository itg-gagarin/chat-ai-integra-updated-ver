import { Module, forwardRef } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module';
import { RulesModule } from '../rules/rules.module';
import { PromptService } from '../prompt/prompt.service';
import { SettingsModule } from '../settings/settings.module';
import { ConversationSessionService } from './conversation-session.service';
import { SalesIntakeService } from './sales-intake.service';

/**
 * The SALES intake and the conversation state it runs on. Exported rather than kept private
 * because both the orchestrator (which plans) and the channel layer (which carries the plan out
 * and sweeps stale intakes) need them, and they must agree on one instance of the policy.
 */
@Module({
  imports: [LlmModule, forwardRef(() => RulesModule), SettingsModule],
  providers: [SalesIntakeService, ConversationSessionService, PromptService],
  exports: [SalesIntakeService, ConversationSessionService, PromptService],
})
export class IntakeModule {}
