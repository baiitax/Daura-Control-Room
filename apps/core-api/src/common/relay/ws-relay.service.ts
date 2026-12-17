import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../db/redis.module';
import { WS_RELAY_CHANNEL, WS_EVENTS, type WsEventName } from '@daura/shared-types';

export interface WsRelayMessage {
  event: WsEventName;
  data: Record<string, unknown>;
}

/**
 * Cross-process WebSocket relay publisher (TRD §3.1). field-api performs
 * writes (SOS via PWA/SMS/USSD) that Situation Room screens — served by
 * cmd-api — must see immediately. Publishing here keeps field-api free of
 * any Socket.io dependency: cmd-api owns all sockets and fans out.
 */
@Injectable()
export class WsRelayService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async publish(event: WsEventName, data: Record<string, unknown>): Promise<void> {
    const message: WsRelayMessage = { event, data };
    await this.redis.publish(WS_RELAY_CHANNEL, JSON.stringify(message));
  }

  /** Convenience: a new incident (identified by its client_event_id). */
  async incidentCreated(clientEventId: string): Promise<void> {
    await this.publish(WS_EVENTS.INCIDENT_CREATED, {
      client_event_id: clientEventId,
    });
  }
}
