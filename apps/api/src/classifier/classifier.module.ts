import { Module, forwardRef } from '@nestjs/common';
import { LabelExamplesModule } from '../labels/label-examples.module';
import { LlmModule } from '../llm/llm.module';
import { RagModule } from '../rag/rag.module';
import { RulesModule } from '../rules/rules.module';
import { ClassifierService } from './classifier.service';

@Module({ imports: [LlmModule, RagModule, LabelExamplesModule, forwardRef(() => RulesModule)], providers: [ClassifierService], exports: [ClassifierService] })
export class ClassifierModule {}
