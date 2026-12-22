import { Module } from '@nestjs/common';
import { ConversationHistoryService } from '../channels/conversation-history.service';
import { ClassifierModule } from '../classifier/classifier.module';
import { LlmModule } from '../llm/llm.module';
import { AdminGuard } from '../rules/admin.guard';
import { RulesModule } from '../rules/rules.module';
import { LabelCorrectionsController } from './label-corrections.controller';
import { LabelCorrectionsService } from './label-corrections.service';
import { LabelExamplesModule } from './label-examples.module';
import { LabelEvaluationController } from './label-evaluation.controller';
import { LabelEvaluationService } from './label-evaluation.service';
import { LabelReviewController } from './label-review.controller';
import { LabelReviewService } from './label-review.service';
import { LabelSuggestionsController } from './label-suggestions.controller';
import { LabelSuggestionsService } from './label-suggestions.service';
import { MonthlyReviewController, MonthlyReviewJobController } from './monthly-review.controller';
import { MonthlyReviewService } from './monthly-review.service';

/**
 * Manual labels (docs/MANUAL-LABELING-PLAN.md), their approval queue and the evaluation set. No
 * queue is registered here: correcting, approving, disabling or evaluating a label never starts a
 * job, a send or a forward. The outside calls are the embedding of a correction when it is approved,
 * the classifier calls of an evaluation run, the wording of a rule suggestion when asked for, and once a month the grouping of OTHERS messages.
 * Rule suggestions write draft policies only, never a published one.
 */
@Module({
  imports: [RulesModule, LlmModule, LabelExamplesModule, ClassifierModule],
  controllers: [LabelCorrectionsController, LabelReviewController, LabelEvaluationController, LabelSuggestionsController, MonthlyReviewController, MonthlyReviewJobController],
  // The list service only reads; this module gets its own instance rather than reaching into ChannelsModule.
  providers: [LabelCorrectionsService, LabelReviewService, LabelEvaluationService, LabelSuggestionsService, MonthlyReviewService, ConversationHistoryService, AdminGuard],
})
export class LabelCorrectionsModule {}
