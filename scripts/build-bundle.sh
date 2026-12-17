#!/usr/bin/env bash
# Builds HornbillOS into a tarball that packaging/install.sh installs from.
#
#   scripts/build-bundle.sh OUT.tar.gz            build everything
#   SKIP_UI=1 scripts/build-bundle.sh OUT.tar.gz  reuse the last UI build (faster)
#
# Used by scripts/deploy-vm.sh and iso/build-iso.sh. Only writes OUT and a temp folder.
# Needs the internet once for npm modules (npm's cache is used after that).
set -euo pipefail

OUT="${1:-}"
if [[ -z "$OUT" ]]; then
  echo "Usage: $0 OUT.tar.gz" >&2
  exit 1
fi
OUT="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
log() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }

log "Building backend and helper"
(cd "$ROOT" && npm run build --silent)

if [[ -z "${SKIP_UI:-}" || ! -f "$ROOT/ui/build/web/index.html" ]]; then
  log "Building web UI"
  (cd "$ROOT/ui" && flutter build web --release)
fi

log "Packing"
PKG="$STAGE/hornbillos"
mkdir -p "$PKG/backend" "$PKG/helper" "$PKG/systemd" "$PKG/bin" "$PKG/avahi"
cp -r "$ROOT/backend/dist" "$ROOT/backend/package.json" "$PKG/backend/"
# The API's npm modules, at the versions in package-lock.json, so installing needs
# no internet. They are plain JavaScript (no native code), so building on any OS works.
log "Collecting the API's npm modules"
DEPS="$STAGE/deps"
mkdir -p "$DEPS/backend" "$DEPS/helper"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$DEPS/"
cp "$ROOT/backend/package.json" "$DEPS/backend/"
cp "$ROOT/helper/package.json" "$DEPS/helper/"
(cd "$DEPS" && npm ci --omit=dev --workspace=backend --ignore-scripts --no-audit --no-fund --loglevel=error)
# Drop the links npm makes to the workspaces themselves.
find "$DEPS/node_modules" -maxdepth 1 -type l -delete
if find "$DEPS/node_modules" -name '*.node' -o -name binding.gyp | grep -q .; then
  echo "Error: an npm module has native code; bundling it from this computer would not work." >&2
  exit 1
fi
cp -r "$DEPS/node_modules" "$PKG/backend/node_modules"
cp -r "$ROOT/helper/dist" "$ROOT/helper/package.json" "$PKG/helper/"
cp -r "$ROOT/ui/build/web" "$PKG/ui"
cp -r "$ROOT/catalog" "$PKG/catalog"
rm -f "$PKG/catalog/README.md"
cp "$ROOT/packaging/systemd/"*.service "$ROOT/packaging/systemd/"*.timer "$PKG/systemd/"
cp "$ROOT/packaging/bin/"* "$PKG/bin/"
cp "$ROOT/packaging/avahi/"*.service "$PKG/avahi/"
cp "$ROOT/packaging/install.sh" "$PKG/install.sh"
# The key that checks HornbillOS updates (made by scripts/make-update-key.mjs).
if [[ -f "$ROOT/packaging/update-key.pub" ]]; then
  cp "$ROOT/packaging/update-key.pub" "$PKG/update-key.pub"
fi
tar -C "$STAGE" -czf "$OUT" hornbillos
log "Bundle: $OUT ($(du -h "$OUT" | cut -f1))"
