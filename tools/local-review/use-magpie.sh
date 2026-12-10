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

# Guard against sending the relay key off-host (qodo #39-2): the documented
# topology is loopback-only. A stale or hand-edited MAGPIE_API_BASE pointing at
# a remote host would otherwise carry the key (and later, review content) off
# this machine. Loopback names resolve via getent so literal IPs and localhost
# variants are both caught.
LOOP_HOST="${BASE#http://}"
LOOP_HOST="${LOOP_HOST%%[:/]*}"   # strip port and any path: 127.0.0.1:3425/x → 127.0.0.1
RESOLVED="$(getent hosts "$LOOP_HOST" 2>/dev/null | awk '{print $1}' || true)"
if [[ -z "$RESOLVED" ]] || ! printf '%s\n' "$RESOLVED" "$LOOP_HOST" | grep -qE '^(127\.|::1$|localhost$)'; then
  echo "Refusing to continue: MAGPIE_API_BASE (${BASE}) does not resolve to loopback." >&2
  echo "This setup is loopback-only by design; edit .env if you really know better." >&2
  exit 1
fi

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
CODE="$(curl -s -o "$PROBE_OUT" -w '%{http_code}' \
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