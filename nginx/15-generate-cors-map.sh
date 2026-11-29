#!/bin/sh
# ==============================================================================
# GastroWise API Gateway — Explicit CORS Origin Map Generator
# Runs automatically via nginx:1.27-alpine /docker-entrypoint.d/ on startup.
#
# Security guarantees:
# - Fail-closed by default: empty ALLOWED_ORIGINS produces an empty allowlist.
# - Never emits wildcard '*' or regex origins (exact literal origin matching).
# - Never injects hardcoded localhost/demo origins (prevents local defaults
#   from leaking into staging or production).
# ==============================================================================
set -eu

OUTPUT_FILE="${CORS_MAP_OUTPUT:-/etc/nginx/conf.d/cors-origins.map}"
RAW_ORIGINS="${CORS_ALLOWED_ORIGINS:-},${ALLOWED_ORIGINS:-},${FRONTEND_URL:-}"

mkdir -p "$(dirname "$OUTPUT_FILE")"

TMP_FILE="${OUTPUT_FILE}.tmp"
SEEN_FILE="${OUTPUT_FILE}.seen"
: > "$TMP_FILE"
: > "$SEEN_FILE"

cleanup() {
    rm -f "$SEEN_FILE" "$TMP_FILE"
}
trap cleanup EXIT

cat << 'EOF' >> "$TMP_FILE"
# Auto-generated at container startup from ALLOWED_ORIGINS / CORS_ALLOWED_ORIGINS / FRONTEND_URL.
# Exact literal origin matches only (fail-closed; no wildcards or regexes).
EOF

COUNT=0
OLD_IFS="$IFS"
IFS=","
for raw_entry in $RAW_ORIGINS; do
    # Trim leading/trailing whitespace and trailing slashes
    origin="$(printf '%s' "$raw_entry" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's:/*$::')"
    [ -z "$origin" ] && continue

    # Reject wildcards, regexes, whitespace, quotes, semicolons, paths, or invalid schemes.
    # Only exact scheme://host[:port] origins are permitted.
    if printf '%s\n' "$origin" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'; then
        if ! grep -Fxq "$origin" "$SEEN_FILE"; then
            printf '%s\n' "$origin" >> "$SEEN_FILE"
            printf '"%s" "$http_origin";\n' "$origin" >> "$TMP_FILE"
            COUNT=$((COUNT + 1))
        fi
    else
        echo "[nginx-cors] Ignoring invalid or unsafe CORS origin entry: ${origin}" >&2
    fi
done
IFS="$OLD_IFS"

mv "$TMP_FILE" "$OUTPUT_FILE"
rm -f "$SEEN_FILE"
trap - EXIT

echo "[nginx-cors] Generated ${OUTPUT_FILE} with ${COUNT} explicit allowed origin(s)." >&2
