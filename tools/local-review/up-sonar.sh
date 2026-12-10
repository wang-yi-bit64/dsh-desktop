#!/usr/bin/env bash
# Bring up SonarQube Community, bootstrap the local token, then run a scan.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker
ensure_env

cd "$HERE"

# Pre-flight BEFORE starting any container (qodo follow-up #2): bootstrap
# refuses to run on a blank SONAR_ADMIN_PASSWORD (the .env.example default is
# now empty on purpose), so a fresh setup without a password used to leave a
# detached SonarQube running with its shipped admin:admin credential. Fail
# fast instead — nothing gets started until the operator fills it in.
PASS="$(envval SONAR_ADMIN_PASSWORD)"
if [[ -z "$PASS" ]]; then
  echo "SONAR_ADMIN_PASSWORD is empty in $ENV_FILE." >&2
  echo "Set a real password first — SonarQube will not be started without one." >&2
  exit 1
fi

compose --profile sonar up -d sonar-db sonarqube
bash ./bootstrap-sonar.sh
compose --profile sonar run --rm sonar-scanner

echo
echo "SonarQube: http://127.0.0.1:9000  (project: dsh-desktop-local)"
echo "Stop it before starting the AI profile: ./down.sh"