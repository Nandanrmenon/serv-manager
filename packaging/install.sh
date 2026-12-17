#!/usr/bin/env bash
# Installs (or updates) HornbillOS from an unpacked build on an Ubuntu Server.
# Run as root from the unpacked folder:  sudo ./install.sh
#
# Folder layout (made by scripts/deploy-vm.sh and iso/build-iso.sh):
#   backend/{dist,package.json}  helper/{dist,package.json}  ui/  catalog/  systemd/  bin/  avahi/
#   update-key.pub (optional: the key HornbillOS updates are signed with)
#
# HORNBILL_NO_START=1: install and enable everything but do not start services.
# HORNBILL_DEBS=/dir: install Ubuntu packages and Node.js only from this folder
# (a flat apt repository, made by iso/fetch-debs.py), with no internet needed.
# The installer ISO's first boot uses it.
set -euo pipefail

NODE_MAJOR="${NODE_MAJOR:-24}"
PREFIX=/usr/lib/hornbillos
UI_DIR=/usr/share/hornbillos/ui
CATALOG_DIR=/usr/share/hornbillos/catalog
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

# ---- apt ---------------------------------------------------------------------
APT_OPTS=(-o DPkg::Lock::Timeout=600)
if [[ -n "${HORNBILL_DEBS:-}" ]]; then
  [[ -f "$HORNBILL_DEBS/Packages" ]] || { echo "$HORNBILL_DEBS has no Packages index." >&2; exit 1; }
  # Only the packages that came with the installer: they were checked against
  # Ubuntu's and NodeSource's signatures when the ISO was built.
  LOCAL_APT="$(mktemp -d)"
  chmod 0755 "$LOCAL_APT"
  trap 'rm -rf "$LOCAL_APT"' EXIT
  mkdir -p "$LOCAL_APT/lists/partial" "$LOCAL_APT/parts"
  echo "deb [trusted=yes] file:$HORNBILL_DEBS ./" >"$LOCAL_APT/sources.list"
  APT_OPTS+=(
    -o "Dir::Etc::SourceList=$LOCAL_APT/sources.list"
    -o "Dir::Etc::SourceParts=$LOCAL_APT/parts"
    -o "Dir::State::Lists=$LOCAL_APT/lists"
  )
fi
apt_get() { DEBIAN_FRONTEND=noninteractive apt-get "${APT_OPTS[@]}" "$@"; }

# ---- Node.js ---------------------------------------------------------------
node_ok() {
  command -v node >/dev/null &&
    [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ]]
}
if ! node_ok; then
  log "Installing Node.js $NODE_MAJOR (NodeSource)"
  install -d -m 0755 /etc/apt/keyrings
  if [[ -n "${HORNBILL_DEBS:-}" ]]; then
    install -m 0644 "$HORNBILL_DEBS/nodesource.gpg" /etc/apt/keyrings/nodesource.gpg
  else
    apt_get update -qq
    apt_get install -y -qq ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
      gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  fi
  # Registered either way, so Node.js gets updates once the server is online.
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    >/etc/apt/sources.list.d/nodesource.list
  apt_get update -qq
  apt_get install -y -qq nodejs
fi
log "Node.js $(node -v)"

# ---- System packages -------------------------------------------------------
# btrfs-progs: storage pool. acl: folder permissions. samba: network shares.
# smartmontools: drive health (installed without its mail-server recommends).
PACKAGES=(btrfs-progs acl samba smartmontools)
NO_RECOMMENDS=(smartmontools)
# The server shows up by itself in Windows "Network" (wsdd-server: the wsdd
# service; the wsdd package alone has no service) and the Mac Finder
# (avahi, which also lets the HornbillOS app find it). Without them everything
# still works by address, so they are optional.
OPTIONAL=(wsdd-server avahi-daemon)

is_installed() { dpkg-query -W -f='${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'; }
missing=()
for pkg in "${PACKAGES[@]}" "${OPTIONAL[@]}"; do
  is_installed "$pkg" || missing+=("$pkg")
done
if ((${#missing[@]})); then
  log "Installing ${missing[*]}"
  apt_get update -qq
  for pkg in "${PACKAGES[@]}"; do
    extra=()
    [[ " ${NO_RECOMMENDS[*]} " == *" $pkg "* ]] && extra=(--no-install-recommends)
    is_installed "$pkg" || apt_get install -y -qq "${extra[@]}" "$pkg"
  done
  for pkg in "${OPTIONAL[@]}"; do
    is_installed "$pkg" || apt_get install -y -qq "$pkg" ||
      echo "Note: could not install $pkg; the server may not appear by name on the network." >&2
  done
fi

# HornbillOS starts Samba itself once storage is set up (and writes this marker).
# Until then it stays off, so a fresh install shares nothing.
if [[ ! -f /etc/hornbillos/sharing-managed ]]; then
  systemctl disable --now --quiet smbd.service nmbd.service wsdd-server.service wsdd.service 2>/dev/null || true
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
rm -rf "$UI_DIR.new" "$CATALOG_DIR.new"
cp -r "$HERE/ui" "$UI_DIR.new"
# The App Store catalog: root-owned and read-only, as the helper only runs apps described here.
cp -r "$HERE/catalog" "$CATALOG_DIR.new"
chown -R root:root "$CATALOG_DIR.new"
chmod -R u=rwX,go=rX "$CATALOG_DIR.new"

# Bundles made by scripts/build-bundle.sh carry the API's npm modules (no internet needed).
if [[ -d "$HERE/backend/node_modules" ]]; then
  cp -r "$HERE/backend/node_modules" "$PREFIX/backend.new/"
else
  log "Installing backend dependencies"
  (cd "$PREFIX/backend.new" && npm install --omit=dev --no-audit --no-fund --loglevel=error)
fi

# Kept for HornbillOS updates: the key that checks them, and this installer,
# which puts the previous version back if an update does not start.
if [[ -f "$HERE/update-key.pub" ]]; then
  install -m 0644 "$HERE/update-key.pub" "$PREFIX/update-key.pub"
fi
install -m 0755 "$HERE/install.sh" "$PREFIX/install.sh"

# Swap in the new version only once everything above worked.
for dir in "$PREFIX/backend" "$PREFIX/helper" "$UI_DIR" "$CATALOG_DIR"; do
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
# Announce the server on the network so the HornbillOS app finds it (avahi
# reads new service files by itself).
if [[ -d /etc/avahi/services && -f "$HERE/avahi/hornbillos.service" ]]; then
  install -m 0644 "$HERE"/avahi/hornbillos.service /etc/avahi/services/hornbillos.service
fi
systemctl daemon-reload
systemctl enable --quiet hornbillos-helper.service hornbillos.service
if [[ -n "${HORNBILL_NO_START:-}" ]]; then
  systemctl enable --quiet hornbillos-scrub.timer hornbillos-clean-deleted.timer
  log "HornbillOS is installed and starts with the next boot"
  exit 0
fi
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
