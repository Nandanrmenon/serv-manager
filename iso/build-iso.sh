#!/usr/bin/env bash
# Builds the HornbillOS installer ISO from the Ubuntu Server 24.04 ISO.
#
#   iso/build-iso.sh                      download Ubuntu (once), build, write iso/build/hornbillos-<version>-amd64.iso
#   SKIP_UI=1 iso/build-iso.sh            reuse the last web UI build
#   UBUNTU_ISO=/path/to.iso iso/build-iso.sh   use an Ubuntu ISO you already have (its checksum is still verified)
#   KEEP_BUNDLE=out.tar.gz iso/build-iso.sh    also keep the HornbillOS bundle (the release's update)
#
# What it does, and does not do:
#   - Runs as your normal user and refuses to run as root.
#   - Only writes inside iso/build/. It never mounts anything, never uses loop
#     devices and never writes to a disk: xorriso copies the Ubuntu ISO into a
#     new ISO file and adds HornbillOS's files to it.
#   - Putting the ISO on a USB stick is up to you (e.g. with Ventoy or your
#     desktop's disk image writer). Check the device twice when you do.
#
# Needs: xorriso, curl, sha256sum, python3, gpg, Node.js 24+ and npm, Flutter
# (unless SKIP_UI with an existing build).
#
# The ISO carries everything HornbillOS installs (Ubuntu packages, Node.js and
# the API's npm modules), so the server installs without the internet.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$ROOT/iso/build"
CACHE="$BUILD/cache"
WORK="$BUILD/work"
SERIES=24.04
MIRROR="https://releases.ubuntu.com/$SERIES"

log() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -ne 0 ]] || die "Do not run this as root. It needs no special rights."
for tool in xorriso curl sha256sum python3 gpg gpgv node npm; do
  command -v "$tool" >/dev/null || die "$tool is not installed."
done
if [[ -z "${SKIP_UI:-}" ]] && ! command -v flutter >/dev/null; then
  die "flutter is not installed (or use SKIP_UI=1 with an existing ui/build/web)."
fi

mkdir -p "$CACHE"
# Start from a clean work folder. Guarded so a wrong variable can never delete anything else.
[[ "$WORK" == "$ROOT/iso/build/work" ]] || die "Unexpected work folder $WORK"
rm -rf "$WORK"
mkdir -p "$WORK/overlay/nocloud" "$WORK/overlay/hornbillos"

# ---- Ubuntu ISO --------------------------------------------------------------
log "Checking the latest Ubuntu Server $SERIES"
curl -fsSL "$MIRROR/SHA256SUMS" -o "$WORK/SHA256SUMS"
if [[ -n "${UBUNTU_ISO:-}" ]]; then
  [[ -f "$UBUNTU_ISO" ]] || die "$UBUNTU_ISO does not exist."
  BASE="$UBUNTU_ISO"
  NAME="$(basename "$UBUNTU_ISO")"
else
  NAME="$(grep -o "ubuntu-${SERIES//./\\.}[.0-9]*-live-server-amd64\.iso" "$WORK/SHA256SUMS" | sort -V | tail -1)"
  [[ -n "$NAME" ]] || die "Could not find a live-server ISO in $MIRROR/SHA256SUMS"
  BASE="$CACHE/$NAME"
  if [[ ! -f "$BASE" ]]; then
    log "Downloading $NAME (about 3 GB, once)"
    curl -fL --retry 3 -C - -o "$BASE.part" "$MIRROR/$NAME"
    mv "$BASE.part" "$BASE"
  fi
fi
log "Verifying $NAME"
EXPECTED="$(grep " \*$NAME\$" "$WORK/SHA256SUMS" | cut -d' ' -f1)"
[[ -n "$EXPECTED" ]] || die "$NAME is not listed in Ubuntu's SHA256SUMS."
echo "$EXPECTED  $BASE" | sha256sum --check --quiet - || die "$NAME is damaged or not genuine; delete it and try again."

# ---- Packages for an offline install -----------------------------------------
# Only what Ubuntu's installer does not already put on the disk, checked
# against Ubuntu's and NodeSource's signing keys (see fetch-debs.py).
log "Collecting Ubuntu packages and Node.js for an offline install"
for layer in ubuntu-server-minimal ubuntu-server-minimal.ubuntu-server; do
  xorriso -osirrox on -indev "$BASE" -extract "/casper/$layer.manifest" "$WORK/$layer.manifest" 2>/dev/null ||
    die "$NAME has no /casper/$layer.manifest"
done
python3 -I "$ROOT/iso/fetch-debs.py" "$CACHE/debs" \
  "$WORK/ubuntu-server-minimal.manifest" "$WORK/ubuntu-server-minimal.ubuntu-server.manifest"
cp -r "$CACHE/debs" "$WORK/overlay/hornbillos/debs"

# ---- HornbillOS --------------------------------------------------------------
VERSION="$(node -p "require('$ROOT/package.json').version")"
OUT="$BUILD/hornbillos-$VERSION-amd64.iso"

"$ROOT/scripts/build-bundle.sh" "$WORK/overlay/hornbillos/hornbillos.tar.gz"
# KEEP_BUNDLE=path also keeps the bundle there: the release publishes it as the update.
if [[ -n "${KEEP_BUNDLE:-}" ]]; then
  cp "$WORK/overlay/hornbillos/hornbillos.tar.gz" "$KEEP_BUNDLE"
fi
cp "$ROOT/iso/autoinstall/user-data" "$ROOT/iso/autoinstall/meta-data" "$WORK/overlay/nocloud/"
cp "$ROOT/iso/firstboot/hornbillos-firstboot" \
  "$ROOT/iso/firstboot/hornbillos-firstboot.service" \
  "$ROOT/iso/firstboot/installing.issue" \
  "$WORK/overlay/hornbillos/"

# ---- Boot menu ---------------------------------------------------------------
# Ubuntu's ISO boots through GRUB on both BIOS and UEFI machines, from this one file.
log "Adding \"Install HornbillOS\" to the boot menu"
xorriso -osirrox on -indev "$BASE" -extract /boot/grub/grub.cfg "$WORK/grub.orig.cfg" 2>/dev/null
chmod u+w "$WORK/grub.orig.cfg"
grep -q '^menuentry' "$WORK/grub.orig.cfg" || die "Unexpected boot menu in $NAME"
awk '
  /^set timeout=/ { print "set timeout=10"; print "set default=0"; next }
  /^menuentry/ && !added {
    print "menuentry \"Install HornbillOS\" {"
    print "\tset gfxpayload=keep"
    print "\tlinux\t/casper/vmlinuz autoinstall ds=nocloud\\;s=/cdrom/nocloud/ ---"
    print "\tinitrd\t/casper/initrd"
    print "}"
    added = 1
  }
  { sub(/"Try or Install Ubuntu Server"/, "\"Plain Ubuntu Server installer (without HornbillOS)\""); print }
' "$WORK/grub.orig.cfg" >"$WORK/grub.cfg"
grep -q 'Install HornbillOS' "$WORK/grub.cfg" || die "Could not add the HornbillOS boot entry"

# ---- New ISO -----------------------------------------------------------------
log "Writing $(basename "$OUT")"
rm -f "$OUT" "$OUT.sha256"
xorriso -indev "$BASE" -outdev "$OUT" \
  -map "$WORK/overlay/nocloud" /nocloud \
  -map "$WORK/overlay/hornbillos" /hornbillos \
  -map "$WORK/grub.cfg" /boot/grub/grub.cfg \
  -boot_image any replay \
  -compliance no_emul_toc \
  2>"$WORK/xorriso.log" || { tail -20 "$WORK/xorriso.log" >&2; die "xorriso failed"; }

(cd "$BUILD" && sha256sum "$(basename "$OUT")" >"$(basename "$OUT").sha256")
rm -rf "$WORK"
log "Done: $OUT ($(du -h "$OUT" | cut -f1))"
log "Try it in a VM: iso/test-vm.sh"
