#!/usr/bin/env bash
# Installs (or updates) HornbillOS from an unpacked build on an Ubuntu Server.
# Run as root from the unpacked folder:  sudo ./install.sh
#
# Folder layout (made by scripts/deploy-vm.sh, later by the .deb build):
#   backend/{dist,package.json}  helper/{dist,package.json}  ui/  systemd/
set -euo pipefail

NODE_MAJOR="${NODE_MAJOR:-24}"
PREFIX=/usr/lib/hornbillos
UI_DIR=/usr/share/hornbillos/ui
HERE="$(cd "$(dirname "$0")" && pwd)"

log() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  echo "Please run as root: sudo $0" >&2
  exit 1
fi
if ! grep -q '^ID=ubuntu' /etc/os-release; then
  echo "HornbillOS needs Ubuntu Server." >&2
  exit 1
fi

# ---- Node.js ---------------------------------------------------------------
node_ok() {
  command -v node >/dev/null &&
    [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ]]
}
if ! node_ok; then
  log "Installing Node.js $NODE_MAJOR (NodeSource)"
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    >/etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs
fi
log "Node.js $(node -v)"

# ---- System packages -------------------------------------------------------
# btrfs-progs: storage pool. acl: folder permissions. samba: network shares.
PACKAGES=(btrfs-progs acl samba)
# The server shows up by itself in Windows "Network" (wsdd) and the Mac Finder
# (avahi). Without them sharing still works by address, so they are optional.
OPTIONAL=(wsdd avahi-daemon)

is_installed() { dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'; }
missing=()
for pkg in "${PACKAGES[@]}" "${OPTIONAL[@]}"; do
  is_installed "$pkg" || missing+=("$pkg")
done
if ((${#missing[@]})); then
  log "Installing ${missing[*]}"
  apt-get update -qq
  for pkg in "${PACKAGES[@]}"; do
    is_installed "$pkg" || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg"
  done
  for pkg in "${OPTIONAL[@]}"; do
    is_installed "$pkg" || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg" ||
      echo "Note: could not install $pkg; the server may not appear by name on the network." >&2
  done
fi

# HornbillOS starts Samba itself once storage is set up (and writes this marker).
# Until then it stays off, so a fresh install shares nothing.
if [[ ! -f /etc/hornbillos/sharing-managed ]]; then
  systemctl disable --now --quiet smbd.service nmbd.service wsdd.service 2>/dev/null || true
fi

# Every account HornbillOS manages belongs to this group.
groupadd --force hornbill-users

# Network guests ("anyone on my network can view") act as this account. It has
# no password and no shell, and can only read folders that allow guests.
if ! id hornbill-guest >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin \
    --comment "HornbillOS network guest" hornbill-guest
fi

# ---- Service account -------------------------------------------------------
if ! id hornbillos >/dev/null 2>&1; then
  log "Creating the hornbillos service account"
  useradd --system --home-dir /var/lib/hornbillos --no-create-home \
    --shell /usr/sbin/nologin --user-group hornbillos
fi

# ---- Files -----------------------------------------------------------------
log "Installing files to $PREFIX and $UI_DIR"
install -d -m 0755 "$PREFIX" /usr/share/hornbillos /etc/hornbillos
install -d -m 0755 "$PREFIX/bin"
install -m 0755 "$HERE"/bin/* "$PREFIX/bin/"
for part in backend helper; do
  rm -rf "$PREFIX/$part.new"
  install -d "$PREFIX/$part.new"
  cp -r "$HERE/$part/dist" "$HERE/$part/package.json" "$PREFIX/$part.new/"
done
rm -rf "$UI_DIR.new"
cp -r "$HERE/ui" "$UI_DIR.new"

log "Installing backend dependencies"
(cd "$PREFIX/backend.new" && npm install --omit=dev --no-audit --no-fund --loglevel=error)

# Swap in the new version only once everything above worked.
for dir in "$PREFIX/backend" "$PREFIX/helper" "$UI_DIR"; do
  rm -rf "$dir.old"
  [[ -d "$dir" ]] && mv "$dir" "$dir.old"
  mv "$dir.new" "$dir"
  rm -rf "$dir.old"
done

if [[ ! -f /etc/hornbillos/hornbillos.env ]]; then
  cat >/etc/hornbillos/hornbillos.env <<'ENV'
# HornbillOS settings. Restart after changes: systemctl restart hornbillos
HORNBILL_PORT=80
# HORNBILL_LOG_LEVEL=info
ENV
fi

# ---- Services --------------------------------------------------------------
log "Installing services"
install -m 0644 "$HERE"/systemd/*.service "$HERE"/systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --quiet hornbillos-helper.service hornbillos.service
systemctl enable --now --quiet hornbillos-scrub.timer hornbillos-clean-deleted.timer
systemctl restart hornbillos-helper.service
systemctl restart hornbillos.service

sleep 2
if systemctl is-active --quiet hornbillos.service && systemctl is-active --quiet hornbillos-helper.service; then
  ip="$(hostname -I | awk '{print $1}')"
  log "HornbillOS is running: open http://${ip:-this-server}/ in your browser"
else
  echo "A HornbillOS service failed to start. See: journalctl -u hornbillos -u hornbillos-helper -n 50" >&2
  exit 1
fi
