#!/usr/bin/env bash
set -euo pipefail

# Reproducible, local-only extraction of gastrowise.restaurants from Cluster01.archive.gz.
# Safety:
# - Uses --network none on an ephemeral (--rm) local mongo:7.0 container.
# - Restores ONLY gastrowise.restaurants (--nsInclude="gastrowise.restaurants").
# - Never connects to Atlas or any remote MongoDB instance.
# - Never modifies temp/source/Cluster01.archive.gz.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ARCHIVE_REL="temp/source/Cluster01.archive.gz"
ARCHIVE_PATH="${REPO_ROOT}/${ARCHIVE_REL}"
OUT_DIR="${REPO_ROOT}/.temp/extracted/cluster01"
OUT_FILE="${OUT_DIR}/restaurants.raw.json"
EXPECTED_COUNT="${EXPECTED_COUNT:-178}"
MONGO_IMAGE="${MONGO_IMAGE:-mongo:7.0}"

if [[ ! -f "${ARCHIVE_PATH}" ]]; then
  echo "ERROR: Source archive not found at ${ARCHIVE_PATH}" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI is required for isolated local extraction." >&2
  exit 1
fi

ARCHIVE_SHA256="$(shasum -a 256 "${ARCHIVE_PATH}" | awk '{print $1}')"
echo "Archive: ${ARCHIVE_REL}"
echo "Archive SHA-256: ${ARCHIVE_SHA256}"

mkdir -p "${OUT_DIR}"

# Run ephemeral mongod + mongorestore + mongoexport strictly inside --network none
EXTRACTED_COUNT="$(
  docker run --rm --network none \
    -v "${REPO_ROOT}:/work" \
    "${MONGO_IMAGE}" \
    bash -c '
      set -euo pipefail
      mkdir -p /tmp/db
      mongod --dbpath /tmp/db --bind_ip 127.0.0.1 --port 27017 --fork --logpath /tmp/mongod.log >/dev/null
      trap "mongod --dbpath /tmp/db --shutdown >/dev/null 2>&1 || true" EXIT
      mongorestore \
        --archive=/work/temp/source/Cluster01.archive.gz \
        --gzip \
        --nsInclude="gastrowise.restaurants" \
        --quiet
      COUNT="$(mongosh --quiet --eval "db.getSiblingDB(\"gastrowise\").restaurants.countDocuments()")"
      mongoexport \
        --db=gastrowise \
        --collection=restaurants \
        --out=/work/.temp/extracted/cluster01/restaurants.raw.json \
        --jsonArray \
        --quiet
      echo "${COUNT}"
    '
)"

EXTRACTED_COUNT="$(echo "${EXTRACTED_COUNT}" | tr -d '[:space:]')"

if [[ "${EXTRACTED_COUNT}" != "${EXPECTED_COUNT}" ]]; then
  echo "ERROR: Expected ${EXPECTED_COUNT} documents in gastrowise.restaurants, got ${EXTRACTED_COUNT}." >&2
  exit 1
fi

echo "Extracted ${EXTRACTED_COUNT} documents to .temp/extracted/cluster01/restaurants.raw.json"
