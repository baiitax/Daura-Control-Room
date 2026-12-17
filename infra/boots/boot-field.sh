#!/bin/bash
ulimit -n 65535
cd /home/user/apps/core-api
exec env \
  PATH=/home/user/.local/bin:/usr/bin:/bin \
  NODE_ENV=production \
  JWT_ACCESS_SECRET=dev-access-secret-0123456789abcdef0123456789 \
  JWT_REFRESH_SECRET=dev-refresh-secret-0123456789abcdef01234567 \
  DATABASE_URL=postgresql://daura@127.0.0.1:5433/daura_command \
  REDIS_URL=redis://127.0.0.1:6379/0 \
  S3_ENDPOINT=http://127.0.0.1:9000 S3_ACCESS_KEY=daura S3_SECRET_ACCESS_KEY=daura-secret-key-0123456789 \
  S3_BUCKET=ec8a-private \
  AT_WEBHOOK_USERNAME=daura-smoke AT_WEBHOOK_PASSWORD=smoke-webhook-pass-32chars-ok \
  RATE_LIMIT_WRITE_PER_MIN=0 PG_POOL_MAX=60 PG_CONN_TIMEOUT_MS=30000 \
  node dist/field-main.js
