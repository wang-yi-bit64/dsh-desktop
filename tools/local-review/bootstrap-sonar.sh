#!/usr/bin/env bash
# First-boot SonarQube setup: change the shipped admin password, mint a local
# scanner token, and persist it to .env (gitignored).
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

HOST="${SONAR_HOST_URL:-http://127.0.0.1:9000}"
PASS="$(envval SONAR_ADMIN_PASSWORD)"
if [[ -z "$PASS" ]]; then
  echo "SONAR_ADMIN_PASSWORD is empty in $ENV_FILE" >&2
  exit 1
fi

echo "Waiting for SonarQube at $HOST ..."
for _ in $(seq 1 90); do
  if curl -fsS "$HOST/api/system/status" 2>/dev/null | grep -q '"status":"UP"'; then
    break
  fi
  sleep 2
done
if ! curl -fsS "$HOST/api/system/status" 2>/dev/null | grep -q '"status":"UP"'; then
  echo "SonarQube did not become UP; check: docker compose --profile sonar logs sonarqube" >&2
  exit 1
fi

# First boot only: admin:admin -> our password. 401 means it already changed.
# The password goes in the POST **body** (form-encoded), not the query string:
# a URL arg lands in process listings and SonarQube access logs (qodo #39-14/15),
# and it must be percent-encoded — a raw &, %, + or # in the password would be
# parsed as syntax and silently corrupt the stored credential.
curl -fsS -u admin:admin -X POST "$HOST/api/users/change_password" \
  --data-urlencode "login=admin" \
  --data-urlencode "previousPassword=admin" \
  --data-urlencode "password=${PASS}" \
  >/dev/null 2>&1 || true

CURRENT_TOKEN="$(envval SONAR_TOKEN)"
if [[ -n "$CURRENT_TOKEN" ]] && curl -fsS -u "${CURRENT_TOKEN}:" "$HOST/api/authentication/validate" 2>/dev/null | grep -q '"valid":true'; then
  echo "Existing SONAR_TOKEN is still valid."
  exit 0
fi

echo "Generating a local scanner token ..."
RESP="$(curl -fsS -u "admin:${PASS}" -X POST "$HOST/api/user_tokens/generate?name=local-ci-$(date +%s)")"
TOKEN="$(printf '%s' "$RESP" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')"
set_envval SONAR_TOKEN "$TOKEN"
echo "Wrote SONAR_TOKEN to $ENV_FILE"