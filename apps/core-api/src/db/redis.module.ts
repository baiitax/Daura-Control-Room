import { Global, Module } from '@nestjs/common';
import Redis from 'ioredis';
import { env } from '../config/env';

export const REDIS_CLIENT = 'REDIS_CLIENT';

/**
 * Global Redis client (TRD §5): idempotency response cache (`idem:<uuid>`),
 * USSD sessions, refresh-token rotation store, IReV config mirror.
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: () => {
        const client = new Redis(env.redisUrl, {
          maxRetriesPerRequest: 3,
          enableReadyCheck: true,
          lazyConnect: false,
        });
        client.on('error', (error) => {
          console.error('[redis] connection error:', error.message);
        });
        return client;
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule {}
