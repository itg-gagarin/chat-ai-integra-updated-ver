import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from './database/database.service';

@Controller()
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get('health')
  async health() {
    const database = await this.database.isHealthy();
    return { status: database ? 'ok' : 'degraded', database, timestamp: new Date().toISOString() };
  }
}
