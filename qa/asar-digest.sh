#!/usr/bin/env bash
# Print a digest per file inside an extracted app directory, ignoring package.json.
set -euo pipefail
cd "$1"; find dist dist-electron -type f | LC_ALL=C sort | xargs -d '\n' sha256sum
