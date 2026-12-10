#!/usr/bin/env bash
# Start PR-Agent polling against the local Magpie relay (no local model).
# PR-Agent WILL comment on open pull requests, so explicit consent is required.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker
ensure_env

TOKEN="$(envval GITHUB_TOKEN)"
REPOS="$(envval PR_AGENT_REPOS)"
MODEL="$(envval MAGPIE_MODEL)"
MODEL="${MODEL:-auto/deepseek-v4.1-flash-1017}"
if [[ -z "$TOKEN" || -z "$REPOS" ]]; then
  echo "GITHUB_TOKEN / PR_AGENT_REPOS are empty in $ENV_FILE" >&2
  exit 1
fi

# Consent gate runs BEFORE any key sync (qodo #39-7): first-time setup used to
# invoke use-magpie.sh (which submits a model request) just to print the
# confirmation instructions. Ask first, then sync.
if [[ "${PR_AGENT_I_UNDERSTAND:-}" != "1" ]]; then
  cat >&2 <<EOF
PR-Agent polling will post review comments on open PRs of:
  $REPOS
every $(envval PR_AGENT_POLL_SECONDS) seconds, using the Magpie relay model:
  $MODEL  ($(envval MAGPIE_API_BASE))

If that is what you want, rerun with:
  PR_AGENT_I_UNDERSTAND=1 ./up-ai.sh
EOF
  exit 1
fi

if [[ -z "$(envval MAGPIE_API_KEY)" ]]; then
  echo "MAGPIE_API_KEY missing; syncing from the local ZCode provider config ..."
  "$HERE/use-magpie.sh"
fi

cd "$HERE"
# network_mode: host is what lets this container reach Magpie's 127.0.0.1:3425.
compose --profile ai up -d pr-agent
echo "Tail it with the same compose command + logs -f pr-agent"
echo "This uses the host's Magpie relay; no Ollama download or local model."