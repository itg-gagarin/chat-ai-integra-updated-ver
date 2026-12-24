import { Module, RequestMethod, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { validateEnvironment } from '@integra/config';
import { QUEUES } from '@integra/shared';
import { DatabaseModule } from './database/database.module';
import { RulesModule } from './rules/rules.module';
import { LlmModule } from './llm/llm.module';
import { ClassifierModule } from './classifier/classifier.module';
import { RagModule } from './rag/rag.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { OrchestratorModule } from './orchestrator/orchestrator.module';
import { PicModule } from './pic/pic.module';
import { ReportingModule } from './reporting/reporting.module';
import { ChannelsModule } from './channels/channels.module';
import { EmailModule } from './email/email.module';
import { LabelCorrectionsModule } from './labels/label-corrections.module';
import { SettingsModule } from './settings/settings.module';
import { HealthController } from './health.controller';
import { AuthModule } from './auth/auth.module';
import { AdminUsersModule } from './admin-users/admin-users.module';
import { CorrelationMiddleware } from './observability/correlation.middleware';
import { RemindersModule } from './reminders/reminders.module';
import { ObservabilityModule } from './observability/observability.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true, envFilePath: ['../../.env', '.env'], validate: validateEnvironment }),
    DatabaseModule,
    AuthModule,
    BullModule.forRootAsync({
      useFactory: () => ({ connection: { url: process.env.REDIS_URL }, prefix: 'integra' }),
    }),
    BullModule.registerQueue(
      { name: QUEUES.incoming },
      { name: QUEUES.outgoing },
      { name: QUEUES.ingestion },
      { name: QUEUES.reindex },
    ),
    RulesModule,
    LlmModule,
    ClassifierModule,
    RagModule,
    KnowledgeModule,
    PicModule,
    ReportingModule,
    OrchestratorModule,
    ChannelsModule,
    EmailModule,
    LabelCorrectionsModule,
    SettingsModule,
    ObservabilityModule,
    RemindersModule,
    AdminUsersModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  /** Every request gets a correlation id before any guard or handler runs (observability/). */
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationMiddleware).forRoutes({ path: '{*splat}', method: RequestMethod.ALL });
  }
}
