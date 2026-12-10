#!/usr/bin/env bash
# One-shot Semgrep CE scan. Findings land in .local-review/semgrep.sarif.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker

cd "$HERE"
mkdir -p .local-review
compose --profile scan run --rm semgrep
echo "SARIF: $HERE/.local-review/semgrep.sarif"
echo "Note: explicit packs p/rust, p/typescript, p/secrets are cached after the first run; --metrics=off keeps findings local."