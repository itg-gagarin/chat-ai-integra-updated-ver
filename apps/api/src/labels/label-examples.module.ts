import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module';
import { LabelExamplesService } from './label-examples.service';

/**
 * The labelled-example lookup, shared by the classifier (every path that classifies: the WhatsApp
 * pipeline, the Playground simulation and preview, the draft simulator) and by the corrections
 * page that approves examples. One instance, so an approval invalidates the classifier's cache.
 */
@Module({ imports: [LlmModule], providers: [LabelExamplesService], exports: [LabelExamplesService] })
export class LabelExamplesModule {}
