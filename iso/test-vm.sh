#!/usr/bin/env bash
# Boots the HornbillOS ISO in a QEMU virtual machine with three virtual disks.
#
#   iso/test-vm.sh            first time: boot the installer; later: boot the installed system
#   iso/test-vm.sh install    boot the installer again (keeps the disk images)
#   iso/test-vm.sh reset      delete this VM's disk images and start over
#   VM_NAME=x iso/test-vm.sh  a second VM with its own disks, in iso/build/vm-x/
#   OFFLINE=1 iso/test-vm.sh  no internet inside the VM (the port forwards below still work),
#                             to check that installing needs none
#
# Safety: the VM only ever sees disk IMAGE FILES created in iso/build/vm/.
# No real disk or /dev path is ever passed to QEMU, and the script refuses to
# run as root, so the installer inside cannot touch this computer's drives.
#
# In the installer, pick the 32 GB disk ("HB-SYSTEM") for the system. The two
# 16 GB disks are for HornbillOS storage, set up later in the browser.
#
# Then open http://localhost:8080 (HornbillOS). The first account you create there
# is also the server login: ssh -p 2222 <that user>@localhost.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VM_NAME="${VM_NAME:-}"
[[ "$VM_NAME" =~ ^[a-z0-9-]*$ ]] || { echo "VM_NAME may only use a-z, 0-9 and -" >&2; exit 1; }
VM="$ROOT/iso/build/vm${VM_NAME:+-$VM_NAME}"
die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -ne 0 ]] || die "Do not run this as root."
command -v qemu-system-x86_64 >/dev/null || die "qemu-system-x86_64 is not installed."
command -v qemu-img >/dev/null || die "qemu-img is not installed."

if [[ "${1:-}" == "reset" ]]; then
  [[ "$VM" == "$ROOT/iso/build/vm" || "$VM" == "$ROOT/iso/build/vm-$VM_NAME" ]] || die "Unexpected VM folder"
  rm -rf "$VM"
  echo "Deleted the test VM's disk images."
  exit 0
fi

ISO="$(ls -t "$ROOT"/iso/build/hornbillos-*-amd64.iso 2>/dev/null | head -1 || true)"

mkdir -p "$VM"
# Every disk is a file inside $VM. Refuse anything else, whatever happens above.
disk() {
  local file="$VM/$1.qcow2" size="$2"
  case "$file" in
    "$VM"/*.qcow2) ;;
    *) die "Refusing disk path $file" ;;
  esac
  [[ -f "$file" ]] || qemu-img create -q -f qcow2 "$file" "$size"
  printf '%s' "$file"
}
SYSTEM="$(disk system 32G)"
DATA1="$(disk data1 16G)"
DATA2="$(disk data2 16G)"

# UEFI firmware (Arch/CachyOS: edk2-ovmf). Its writable settings live with the VM.
CODE=""
for f in /usr/share/edk2/x64/OVMF_CODE.4m.fd /usr/share/OVMF/OVMF_CODE_4M.fd /usr/share/edk2-ovmf/x64/OVMF_CODE.fd; do
  [[ -f "$f" ]] && CODE="$f" && break
done
FIRMWARE=()
if [[ -n "$CODE" ]]; then
  VARS="$VM/uefi-vars.fd"
  [[ -f "$VARS" ]] || cp "$(dirname "$CODE")/$(basename "$CODE" | sed 's/CODE/VARS/')" "$VARS"
  FIRMWARE=(-drive "if=pflash,format=raw,readonly=on,file=$CODE" -drive "if=pflash,format=raw,file=$VARS")
else
  echo "Note: no UEFI firmware found; booting with legacy BIOS."
fi

ACCEL=(-machine q35)
[[ -r /dev/kvm && -w /dev/kvm ]] && ACCEL=(-machine q35,accel=kvm -cpu host)

BOOT=()
INSTALLING=""
if [[ "${1:-}" == "install" || ! -f "$VM/installed" ]]; then
  [[ -n "$ISO" ]] || die "No ISO found. Build it first: iso/build-iso.sh"
  echo "Booting the installer from $(basename "$ISO")"
  echo "Pick the 32 GB disk (HB-SYSTEM) for the system. The VM closes when the installer reboots;"
  echo "then run iso/test-vm.sh again to start the installed server."
  # The ISO boots first; -no-reboot ends the VM at the installer's reboot instead of starting it again.
  BOOT=(-drive "file=$ISO,if=none,id=cd,media=cdrom,readonly=on" -device "ide-cd,drive=cd,bootindex=0" -no-reboot)
  INSTALLING=1
fi

# Catalog apps' web pages, forwarded at the same port number so the Open links
# in the Apps page work from this computer (Cockpit 9090 is https).
APP_FWD=""
RESTRICT=""
[[ -n "${OFFLINE:-}" ]] && RESTRICT=",restrict=on" && echo "The VM has no internet (OFFLINE=1)."
for port in 8096 9090 8123 13378 2283 4533 8384 3001; do
  APP_FWD+=",hostfwd=tcp:127.0.0.1:$port-:$port"
done

qemu-system-x86_64 \
  "${ACCEL[@]}" "${FIRMWARE[@]}" \
  -smp 4 -m 6G \
  -drive "file=$SYSTEM,if=none,id=sys,format=qcow2" -device "virtio-blk-pci,drive=sys,serial=HB-SYSTEM,bootindex=1" \
  -drive "file=$DATA1,if=none,id=d1,format=qcow2" -device "virtio-blk-pci,drive=d1,serial=HB-DATA-1" \
  -drive "file=$DATA2,if=none,id=d2,format=qcow2" -device "virtio-blk-pci,drive=d2,serial=HB-DATA-2" \
  "${BOOT[@]}" \
  -nic "user,model=virtio-net-pci${RESTRICT},hostfwd=tcp:127.0.0.1:8080-:80,hostfwd=tcp:127.0.0.1:2222-:22${APP_FWD}" \
  -name HornbillOS-test

if [[ -n "$INSTALLING" ]]; then
  # Only count it as installed if something was written to the system disk (an install is several GB).
  used="$(qemu-img info --output=json "$SYSTEM" | sed -n 's/.*"actual-size": *\([0-9]*\).*/\1/p' | head -1)"
  if [[ "${used:-0}" -gt $((1024 * 1024 * 1024)) ]]; then
    touch "$VM/installed"
    echo "The installer finished. Run the same command again to start the server."
  else
    echo "The VM stopped before anything was installed. Run the same command again to restart the installer."
  fi
fi
