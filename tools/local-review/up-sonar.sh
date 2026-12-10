#!/usr/bin/env bash
# Bring up SonarQube Community, bootstrap the local token, then run a scan.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker
ensure_env

cd "$HERE"
compose --profile sonar up -d sonar-db sonarqube
bash ./bootstrap-sonar.sh
compose --profile sonar run --rm sonar-scanner

echo
echo "SonarQube: http://127.0.0.1:9000  (project: dsh-desktop-local)"
echo "Stop it before starting the AI profile: ./down.sh"