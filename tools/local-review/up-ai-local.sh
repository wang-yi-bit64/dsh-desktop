#!/usr/bin/env bash
# Fallback AI reviewer: local Ollama (profile ai-local). Uses 2-3 GB of RAM.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
require_docker
ensure_env

TOKEN="$(envval GITHUB_TOKEN)"
REPOS="$(envval PR_AGENT_REPOS)"
MODEL="$(envval OLLAMA_MODEL)"
MODEL="${MODEL:-qwen2.5-coder:3b}"
if [[ -z "$TOKEN" || -z "$REPOS" ]]; then
  echo "GITHUB_TOKEN / PR_AGENT_REPOS are empty in $ENV_FILE" >&2
  exit 1
fi
if [[ "${PR_AGENT_I_UNDERSTAND:-}" != "1" ]]; then
  cat >&2 <<EOF
PR-Agent polling will post review comments on open PRs of:
  $REPOS
every $(envval PR_AGENT_POLL_SECONDS) seconds, using local model:
  $MODEL

If that is what you want, rerun with:
  PR_AGENT_I_UNDERSTAND=1 ./up-ai-local.sh
EOF
  exit 1
fi

cd "$HERE"
compose --profile ai-local up -d ollama
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:11434/api/tags >/dev/null
compose --profile ai-local run --rm ollama-pull
compose --profile ai-local up -d pr-agent-local
echo "Tail it with the same compose command + logs -f pr-agent-local"