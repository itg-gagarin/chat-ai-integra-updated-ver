import { Module, forwardRef } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { ClassifierModule } from '../classifier/classifier.module';
import { IntakeModule } from '../intake/intake.module';
import { RuleFileLoaderService } from './rule-file-loader.service';
import { ProductRouterService } from './product-router.service';
import { RuleSourceAdapterService } from './rule-source-adapter.service';
import { RuleCompilerService } from './rule-compiler.service';
import { RuleRegistryService } from './rule-registry.service';
import { RuleEvaluatorService } from './rule-evaluator.service';
import { RuleActionExecutorService } from './rule-action-executor.service';
import { RuleEngineService } from './rule-engine.service';
import { RulePolicyStoreService } from './rule-policy-store.service';
import { RulePolicySimulatorService } from './rule-policy-simulator.service';
import { RulePolicyService } from './rule-policy.service';
import { RulePolicyController } from './rule-policy.controller';
import { RulesController } from './rules.controller';
import { AdminGuard } from './admin.guard';
import { DepartmentSettingsController } from './department-settings.controller';
import { CategoriesController } from './categories.controller';
import { CategoryCatalogService } from './category-catalog.service';

/**
 * ClassifierModule already imports this one — it reads the category policy out of the registry —
 * so the draft simulator's use of ClassifierService closes a cycle that forwardRef opens. The
 * simulator injects the classifier optionally, so a context without it simply reports that AI
 * classification is unavailable instead of failing to construct.
 *
 * Controller order matters: RulePolicyController is listed first so `/rules/policy/...` resolves
 * there rather than matching RulesController's `GET /rules/:id`.
 */
@Module({
  // IntakeModule imports this one for the registry, so the simulator's use of the intake policy
  // closes a second cycle. Optional injection again: without it, the preview simply reports that
  // the intake is off rather than refusing to construct.
  imports: [forwardRef(() => ClassifierModule), forwardRef(() => IntakeModule), SettingsModule],
  controllers: [RulePolicyController, RulesController, CategoriesController, DepartmentSettingsController],
  providers: [
    RuleFileLoaderService, RuleSourceAdapterService, RuleCompilerService, RuleRegistryService,
    RuleEvaluatorService, RuleActionExecutorService, RuleEngineService,
    RulePolicyStoreService, RulePolicySimulatorService, RulePolicyService, ProductRouterService,
    CategoryCatalogService, AdminGuard,
  ],
  exports: [RuleRegistryService, RuleEngineService, RuleFileLoaderService, RuleCompilerService, RuleSourceAdapterService, RulePolicyService, RulePolicyStoreService, ProductRouterService, CategoryCatalogService],
})
export class RulesModule {}
