#!/usr/bin/env bash
set -euo pipefail
: "${SONGSEAL_REAL_EXECUTABLE:?Set the packaged application executable}"
exec "$(dirname "$0")/collect-network-trace.sh" "$SONGSEAL_REAL_EXECUTABLE" "$@"
