#!/bin/bash
# Resident IReV celery entry: /tmp/boot-irev.sh worker|beat [celery args…]
ulimit -n 65535
cd /home/user/services/irev-worker
export PATH=/home/user/.local/bin:/usr/bin:/bin
export PYTHONPATH=/home/user/services/irev-worker/src
export NODE_ENV=production
export DATABASE_URL=postgresql://daura@127.0.0.1:5433/daura_command
export REDIS_URL=redis://127.0.0.1:6379/0
export FEATURE_IREV_POLLING=true
export IREV_API_BASE=http://127.0.0.1:9999/api/v1
export IREV_ALLOWED_HOSTS=127.0.0.1,inecelectionresults.ng,inec.gov.ng
export S3_ENDPOINT=http://127.0.0.1:9000
export S3_ACCESS_KEY=minioadmin
export S3_SECRET_ACCESS_KEY=minioadmin
export S3_BUCKET=daura-ec8a-evidence
export GEMINI_API_BASE=http://127.0.0.1:9998
export AZURE_DI_ENDPOINT=http://127.0.0.1:9997
export POLL_INTERVAL_MIN_SEC=60
export POLL_INTERVAL_MAX_SEC=120
exec /usr/local/bin/python3 -m celery -A irev_worker.tasks:celery_app "$@"
