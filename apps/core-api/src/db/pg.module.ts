import { Global, Module } from '@nestjs/common';
import { Pool } from 'pg';
import { env } from '../config/env';

export const PG_POOL = 'PG_POOL';

/**
 * Global PostgreSQL pool. The schema lives in infra/migrations (SQL is the
 * single source of truth — decision D-7: raw `pg` over an ORM so PostGIS
 * columns, partial indexes and append-only triggers never drift).
 */
@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () => {
        if (!env.databaseUrl) {
          throw new Error(
            'DATABASE_URL is not configured — see .env.example',
          );
        }
        const pool = new Pool({
          connectionString: env.databaseUrl,
          max: env.pgPoolMax,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: env.pgConnTimeoutMs,
          application_name: 'daura-command-core-api',
        });
        pool.on('error', (error) => {
          console.error('[pg] idle client error:', error.message);
        });
        return pool;
      },
    },
  ],
  exports: [PG_POOL],
})
export class PgModule {}
