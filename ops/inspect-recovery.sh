#!/usr/bin/env bash
# Read-only inspection. No credentials, production documents, or object contents are exported.
set -euo pipefail
if [[ $# != 3 ]]; then
  echo "Usage: bash ops/inspect-recovery.sh PROJECT_ID DATABASE_ID STORAGE_BUCKET_NAME" >&2
  exit 2
fi
project=$1 database=$2 bucket=$3
if [[ ! $project =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ || $project == demo-* ]] ||
   [[ $database != '(default)' && ! $database =~ ^[a-z][a-z0-9-]{2,61}[a-z0-9]$ ]] ||
   [[ ! $bucket =~ ^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$ ]]; then
  echo "Provide explicit verified real project, database and bucket identifiers." >&2
  exit 2
fi
command -v gcloud >/dev/null || { echo "Install gcloud CLI first." >&2; exit 1; }
echo "Inspecting metadata only: $project / $database / $bucket"
gcloud firestore databases describe --project="$project" --database="$database" --format=json
gcloud firestore backups schedules list --project="$project" --database="$database" --format=json
gcloud firestore backups list --project="$project" --format=json
gcloud storage buckets describe "gs://$bucket" --project="$project" --format=json
