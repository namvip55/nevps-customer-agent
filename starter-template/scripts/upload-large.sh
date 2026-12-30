#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <path-to-file> [optional-vps-order-id]" >&2
  exit 1
fi

FILE_PATH="$1"
VPS_ORDER_ID="${2:-}"

if [[ ! -f "$FILE_PATH" ]]; then
  echo "File not found: $FILE_PATH" >&2
  exit 1
fi

FILE_SIZE=$(wc -c < "$FILE_PATH" | tr -d '[:space:]')
MAX_BYTES=$((80 * 1024 * 1024))
if [[ "$FILE_SIZE" -le 0 || "$FILE_SIZE" -gt "$MAX_BYTES" ]]; then
  echo "File size must be between 1 byte and 80MB." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/../.env.local"
API_BASE="${NEVPS_API_BASE_URL:-}"
TOKEN="${NEVPS_MCP_TOKEN:-}"

if [[ -f "$ENV_FILE" ]]; then
  while IFS='=' read -r k v; do
    k="${k%%[[:space:]]*}"
    [[ -z "$k" || "$k" == \#* ]] && continue
    v="${v%$'\r'}"
    v="${v#\"}"
    v="${v%\"}"
    v="${v#\'}"
    v="${v%\'}"
    if [[ "$k" == "NEVPS_API_BASE_URL" && -z "$API_BASE" ]]; then API_BASE="$v"; fi
    if [[ "$k" == "NEVPS_MCP_TOKEN" && -z "$TOKEN" ]]; then TOKEN="$v"; fi
  done < "$ENV_FILE"
fi

API_BASE="${API_BASE:-https://nevps.cloud}"
API_BASE="${API_BASE%/}"

if [[ -z "$TOKEN" || "$TOKEN" == "<DAN_MA_KET_NOI_VAO_DAY>" ]]; then
  echo "NEVPS_MCP_TOKEN is missing or still placeholder in .env.local." >&2
  exit 1
fi

FILE_NAME="$(basename "$FILE_PATH")"
HEADER_ARGS=(-H "Authorization: Bearer $TOKEN" -H "Content-Type: application/octet-stream" -H "x-file-name: $FILE_NAME")
if [[ -n "$VPS_ORDER_ID" ]]; then
  HEADER_ARGS+=(-H "x-vps-order-id: $VPS_ORDER_ID")
fi

echo "Uploading $FILE_NAME ($FILE_SIZE bytes)..." >&2
curl -fsS -X POST "${API_BASE}/api/customer-agent/artifacts" "${HEADER_ARGS[@]}" --data-binary "@${FILE_PATH}"
echo ""
