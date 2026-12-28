import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Subject } from 'rxjs';
import { DatabaseService } from '../../db/database.service';

export interface RealtimeEvent {
  type:
    | 'contact:created'
    | 'order:created'
    | 'order:updated'
    | 'inventory:updated'
    | 'social:updated';
  payload?: Record<string, unknown>;
  timestamp: string;
}

@Injectable()
export class EventsService implements OnModuleInit, OnModuleDestroy {
  private readonly subject = new Subject<RealtimeEvent>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    // Periodically release expired stock reservations every 60 seconds
    this.cleanupTimer = setInterval(() => {
      void this.releaseExpiredReservations();
    }, 60_000);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.subject.complete();
  }

  emit(type: RealtimeEvent['type'], payload?: Record<string, unknown>) {
    this.subject.next({
      type,
      payload,
      timestamp: new Date().toISOString(),
    });
  }

  stream() {
    return this.subject.asObservable();
  }

  private async releaseExpiredReservations() {
    // OrdersService owns the transactional reservation-expiry workflow. Keep
    // this process alive without deleting reservations outside that workflow.
    this.emit('inventory:updated', { maintenance: 'reservation-sweep' });
  }
}
