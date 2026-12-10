#!/usr/bin/env bash
# Sync the Magpie relay key from the local ZCode provider config into .env,
# then probe the Anthropic Messages endpoint once. The key is never printed.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
ensure_env

BASE="$(envval MAGPIE_API_BASE)"
BASE="${BASE:-http://127.0.0.1:3425}"
# The imported key must never leave this host: only loopback origins are allowed.
if ! [[ "$BASE" =~ ^https?://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(/[^[:space:]]*)?$ ]]; then
  echo "MAGPIE_API_BASE must be a loopback origin (127.0.0.1, localhost or [::1]); got: ${BASE}" >&2
  exit 1
fi
MODEL="$(envval MAGPIE_MODEL)"
MODEL="${MODEL:-auto/deepseek-v4.1-flash-1017}"

KEY="$(python3 - "$HOME/.zcode/v2/provider_config.json" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1]))
    rules = data["config"]["providerConfigRules"]["providerRules"]
    for rule in rules:
        if rule.get("providerId") == "magpie":
            key = rule.get("config", {}).get("access", {}).get("apiKey")
            if key:
                print(key, end="")
                break
except Exception as exc:
    print("", end="")
PY
)"
if [[ -z "$KEY" ]]; then
  echo "Could not read a Magpie API key from ~/.zcode/v2/provider_config.json" >&2
  exit 1
fi

CODE="$(curl -s --noproxy '*' -o /tmp/magpie-local-review-probe.json -w '%{http_code}' \
  -X POST "${BASE%/}/v1/messages" \
  -H "x-api-key: ${KEY}" \
  -H 'content-type: application/json' \
  -H 'anthropic-version: 2023-06-01' \
  -d "{\"model\":\"${MODEL}\",\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"Reply with OK.\"}]}" || true)"
if [[ "$CODE" != "200" && "$CODE" != "201" ]]; then
  echo "Magpie probe failed: HTTP ${CODE} at ${BASE} (model ${MODEL})" >&2
  exit 1
fi

set_envval MAGPIE_API_BASE "$BASE"
set_envval MAGPIE_API_KEY "$KEY"
echo "Magpie probe OK (HTTP ${CODE}); key synced to $ENV_FILE (value not printed)."