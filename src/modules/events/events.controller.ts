import { Controller, MessageEvent, Sse } from '@nestjs/common';
import { map, Observable } from 'rxjs';
import { Public } from '../auth/auth.guard';
import { EventsService } from './events.service';

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Public()
  @Sse('stream')
  stream(): Observable<MessageEvent> {
    return this.events.stream().pipe(
      map((evt) => ({
        data: evt,
      })),
    );
  }
}
