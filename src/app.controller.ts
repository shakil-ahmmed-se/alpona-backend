import {
  Controller,
  Get,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppService } from './app.service';
import { DatabaseService } from './db/database.service';
import { Public } from './modules/auth/auth.guard';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    @Optional() private readonly db?: DatabaseService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Public()
  @Get('health')
  health() {
    if (!this.db)
      return {
        status: 'ok',
        database: 'not-configured',
        timestamp: new Date().toISOString(),
      };
    return this.db
      .query('SELECT 1')
      .then(() => ({
        status: 'ok',
        database: 'ok',
        timestamp: new Date().toISOString(),
      }))
      .catch(() => {
        throw new ServiceUnavailableException({
          status: 'degraded',
          database: 'unavailable',
        });
      });
  }
}
