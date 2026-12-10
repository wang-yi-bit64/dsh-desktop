#!/usr/bin/env bash
# Stop every local-review service (all profiles). Named volumes are kept.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker
cd "$HERE"
compose --profile sonar --profile scan --profile ai --profile ai-local down --remove-orphans
echo "Volumes kept. Remove them with the same compose command + down -v"