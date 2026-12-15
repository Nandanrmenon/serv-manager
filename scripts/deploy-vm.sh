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

log "Building backend and helper"
(cd "$ROOT" && npm run build --silent)

if [[ -z "${SKIP_UI:-}" ]]; then
  log "Building web UI"
  (cd "$ROOT/ui" && flutter build web --release)
fi

log "Packing"
PKG="$STAGE/hornbillos"
mkdir -p "$PKG/backend" "$PKG/helper" "$PKG/systemd" "$PKG/bin"
cp -r "$ROOT/backend/dist" "$ROOT/backend/package.json" "$PKG/backend/"
cp -r "$ROOT/helper/dist" "$ROOT/helper/package.json" "$PKG/helper/"
cp -r "$ROOT/ui/build/web" "$PKG/ui"
cp "$ROOT/packaging/systemd/"*.service "$ROOT/packaging/systemd/"*.timer "$PKG/systemd/"
cp "$ROOT/packaging/bin/"* "$PKG/bin/"
cp "$ROOT/packaging/install.sh" "$PKG/install.sh"
tar -C "$STAGE" -czf "$STAGE/hornbillos.tar.gz" hornbillos

log "Copying to $TARGET"
scp -q "$STAGE/hornbillos.tar.gz" "$TARGET:/tmp/hornbillos.tar.gz"

log "Installing on $TARGET"
ssh -t "$TARGET" 'set -e
  rm -rf /tmp/hornbillos && tar -C /tmp -xzf /tmp/hornbillos.tar.gz
  sudo bash /tmp/hornbillos/install.sh
  rm -rf /tmp/hornbillos /tmp/hornbillos.tar.gz'
