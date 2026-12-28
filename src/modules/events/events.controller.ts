import {
  Controller,
  MessageEvent,
  Query,
  Sse,
  UnauthorizedException,
} from '@nestjs/common';
import { map, Observable } from 'rxjs';
import { Public } from '../auth/auth.guard';
import { verifyJwt } from '../../common/utils/crypto.util';
import { getJwtSecret } from '../../common/utils/jwt-secret.util';
import { EventsService } from './events.service';

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Public()
  @Sse('stream')
  stream(@Query('token') token?: string): Observable<MessageEvent> {
    if (!token || !verifyJwt(token, getJwtSecret())) {
      throw new UnauthorizedException(
        'A valid bearer token query parameter is required',
      );
    }
    return this.events.stream().pipe(
      map((evt) => ({
        data: evt,
      })),
    );
  }
}
