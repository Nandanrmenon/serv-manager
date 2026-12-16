#!/usr/bin/env bash
# Builds HornbillOS and installs it on a test Ubuntu Server over SSH.
#
#   scripts/deploy-vm.sh user@192.168.1.50          build everything, then deploy
#   SKIP_UI=1 scripts/deploy-vm.sh user@host        reuse the last UI build (faster)
#
# The remote user needs sudo. You will be asked for the sudo password.
set -euo pipefail

TARGET="${1:-}"
if [[ -z "$TARGET" ]]; then
  echo "Usage: $0 user@host" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
log() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }

"$ROOT/scripts/build-bundle.sh" "$STAGE/hornbillos.tar.gz"

log "Copying to $TARGET"
scp -q "$STAGE/hornbillos.tar.gz" "$TARGET:/tmp/hornbillos.tar.gz"

log "Installing on $TARGET"
ssh -t "$TARGET" 'set -e
  rm -rf /tmp/hornbillos && tar -C /tmp -xzf /tmp/hornbillos.tar.gz
  sudo bash /tmp/hornbillos/install.sh
  rm -rf /tmp/hornbillos /tmp/hornbillos.tar.gz'
