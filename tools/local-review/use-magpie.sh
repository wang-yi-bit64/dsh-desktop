#!/usr/bin/env bash
# Sync the Magpie relay key from the local ZCode provider config into .env,
# then probe the Anthropic Messages endpoint once. The key is never printed.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
ensure_env

BASE="$(envval MAGPIE_API_BASE)"
BASE="${BASE:-http://127.0.0.1:3425}"
MODEL="$(envval MAGPIE_MODEL)"
MODEL="${MODEL:-auto/deepseek-v4.1-flash-1017}"

# Guard against sending the relay key off-host (qodo #39-2, hardened per
# follow-up #1): validating a hostname *fragment* is not enough — curl resolves
# the URL itself and could pick a non-loopback address, and a name→IP check can
# diverge from what the HTTP client connects to (TOCTOU, /etc/hosts tricks,
# proxy env). So: extract the **port only**, build the URL from the fixed
# numeric loopback address 127.0.0.1, and disable proxies for the probe. The
# connection can now never leave the host regardless of what MAGPIE_API_BASE
# says; the configured base is kept in .env for the containers but the probe
# does not trust it.
LOOP_PORT="${BASE#http://}"
LOOP_PORT="${LOOP_PORT%%/*}"   # strip any path first
LOOP_PORT="${LOOP_PORT##*:}"       # 127.0.0.1:3425 → 3425; bare host (no colon) → unchanged
if ! [[ "$LOOP_PORT" =~ ^[0-9]{1,5}$ ]] || [[ "$LOOP_PORT" -lt 1 || "$LOOP_PORT" -gt 65535 ]]; then
  echo "Refusing to continue: cannot read a valid port from MAGPIE_API_BASE (${BASE})." >&2
  echo "Expected the form http://<loopback-host>:<port>; this setup is loopback-only by design." >&2
  exit 1
fi
BASE="http://127.0.0.1:${LOOP_PORT}"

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

# Probe response goes to a fresh mktemp file, not a predictable /tmp name
# (qodo #39-8: a fixed name in the shared temp dir lets this run clobber a
# file another local user created). The file is deleted right after; the key
# itself travels via a header argument (never printed, same as before).
PROBE_OUT="$(mktemp)"
trap 'rm -f "$PROBE_OUT"' EXIT
CODE="$(curl -s --noproxy '*' -o "$PROBE_OUT" -w '%{http_code}' \
  -X POST "${BASE%/}/v1/messages" \
  -H "x-api-key: ${KEY}" \
  -H 'content-type: application/json' \
  -H 'anthropic-version: 2023-06-01' \
  -d "{\"model\":\"${MODEL}\",\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"Reply with OK.\"}]}" || true)"
rm -f "$PROBE_OUT"
trap - EXIT
if [[ "$CODE" != "200" && "$CODE" != "201" ]]; then
  echo "Magpie probe failed: HTTP ${CODE} at ${BASE} (model ${MODEL})" >&2
  exit 1
fi

set_envval MAGPIE_API_BASE "$BASE"
set_envval MAGPIE_API_KEY "$KEY"
echo "Magpie probe OK (HTTP ${CODE}); key synced to $ENV_FILE (value not printed)."