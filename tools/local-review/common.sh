#!/usr/bin/env bash
# Small shared helpers. No secrets are sourced into the shell: .env contains a
# JSON value (PR_AGENT_REPOS) and would be unsafe to `source` literally.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HERE/.env"

# Filled by require_docker: docker compose v2, podman-compose, or podman compose.
COMPOSE_BIN=()

require_docker() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    COMPOSE_BIN=(docker compose)
    return 0
  fi
  # Prefer the standalone podman-compose over `podman compose`'s provider
  # auto-detection: the latter can pick Docker's v1 python compose by mistake.
  if command -v podman-compose >/dev/null 2>&1; then
    COMPOSE_BIN=(podman-compose)
    return 0
  fi
  if command -v podman >/dev/null 2>&1 && podman compose version >/dev/null 2>&1; then
    COMPOSE_BIN=(podman compose)
    return 0
  fi
  echo "No compose runtime found. Install one of:" >&2
  echo "  sudo apt install -y uidmap podman podman-compose   # Deepin/Debian, rootless Podman" >&2
  echo "  Docker Engine + docker compose v2" >&2
  exit 1
}

compose() {
  "${COMPOSE_BIN[@]}" "$@"
}

ensure_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    # The copy is created owner-only (600) from the start: on a shared host the
    # window between "cp" and the first token rewrite must not expose what the
    # user is about to paste in (qodo #39-6). A pre-existing file is tightened
    # too, in case it was created by hand with a looser umask.
    (umask 077 && cp "$HERE/.env.example" "$ENV_FILE")
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    echo "Created $ENV_FILE from .env.example (permissions 600). Fill it in, then rerun." >&2
    exit 1
  fi
}

envval() {
  # Reads KEY=value literally; safe for JSON values such as PR_AGENT_REPOS.
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

set_envval() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  grep -v "^$key=" "$ENV_FILE" >"$tmp" || true
  printf '%s=%s\n' "$key" "$value" >>"$tmp"
  mv "$tmp" "$ENV_FILE"
}