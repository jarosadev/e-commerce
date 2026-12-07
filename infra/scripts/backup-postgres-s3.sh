#!/usr/bin/env bash
# ==============================================================================
# Daily Automated PostgreSQL Backup -> S3 / Cloudflare R2 (with retention)
# Usage:
#   DATABASE_URL="postgresql://..." S3_BACKUP_BUCKET="s3://vendexa-backups" \
#   S3_ENDPOINT="https://<account>.r2.cloudflarestorage.com" ./backup-postgres-s3.sh
# ==============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${S3_BACKUP_BUCKET:?S3_BACKUP_BUCKET is required (e.g. s3://vendexa-backups)}"

BACKUP_PREFIX="${BACKUP_PREFIX:-postgres}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_DIR="$(mktemp -d)"
ARCHIVE_NAME="ecommerce-saas-${TIMESTAMP}.sql.gz"
ARCHIVE_PATH="${TMP_DIR}/${ARCHIVE_NAME}"

trap 'rm -rf "${TMP_DIR}"' EXIT

echo "[$(date -u +%FT%TZ)] Starting PostgreSQL dump..."
pg_dump "${DATABASE_URL}" --no-owner --no-acl --format=plain | gzip -9 > "${ARCHIVE_PATH}"

FILESIZE="$(du -h "${ARCHIVE_PATH}" | awk '{print $1}')"
echo "[$(date -u +%FT%TZ)] Dump compressed (${FILESIZE}): ${ARCHIVE_NAME}"

AWS_ARGS=()
if [[ -n "${S3_ENDPOINT:-}" ]]; then
  AWS_ARGS+=(--endpoint-url "${S3_ENDPOINT}")
fi

TARGET_URI="${S3_BACKUP_BUCKET%/}/${BACKUP_PREFIX}/${ARCHIVE_NAME}"
echo "[$(date -u +%FT%TZ)] Uploading to ${TARGET_URI}..."
aws "${AWS_ARGS[@]}" s3 cp "${ARCHIVE_PATH}" "${TARGET_URI}" --only-show-errors

echo "[$(date -u +%FT%TZ)] Backup uploaded successfully."
echo "[$(date -u +%FT%TZ)] Retention policy: keep last ${RETENTION_DAYS} days (configure S3/R2 bucket lifecycle rule)."
