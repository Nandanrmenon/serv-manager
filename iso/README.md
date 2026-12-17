# Installer ISO

Builds a HornbillOS installer from the Ubuntu Server 24.04 LTS ISO: boot it,
choose the system disk, and the server comes up with the browser setup wizard.

```sh
iso/build-iso.sh            # needs xorriso, curl, python3, gpg, Node.js 24+, Flutter
iso/test-vm.sh              # try it in QEMU with three virtual disks
OFFLINE=1 iso/test-vm.sh    # the same, with no internet inside the VM
VM_NAME=x iso/test-vm.sh    # a second test VM with its own disks (iso/build/vm-x/)
```

The ISO lands in `iso/build/hornbillos-<version>-amd64.iso` (with a `.sha256`).
The Ubuntu ISO is downloaded once to `iso/build/cache/` and checked against
Ubuntu's published checksums on every build.

GitHub builds it too (`.github/workflows/iso.yml`): run **Installer ISO** from
the Actions tab to get the ISO as a download, or push a tag matching
`package.json`'s version (`v0.1.0`) to publish a release. GitHub allows 2 GiB
per release file, so the release carries the ISO in parts with join
instructions; the workflow download is the whole ISO.

## What the installer does

1. The boot menu starts **Install HornbillOS** after 10 seconds. (Ubuntu's
   plain installer is still in the menu.)
2. Everything is answered automatically except **Storage**: you choose the
   disk for the system, and confirm that it is erased. The installer never
   picks a disk by itself, so it cannot wipe a drive that holds data. Choose
   the small system disk; the data drives are set up later in the browser.
   The server is named `hornbill` (reachable as `hornbill.local`; it can be
   renamed in the setup wizard). No Linux account is created here.
3. After the reboot, `hornbillos-firstboot` gives the system the rest of its
   disk (Ubuntu's LVM layout leaves half unused), then installs HornbillOS from
   the bundle on the ISO (`packaging/install.sh`). No internet is needed: the
   Ubuntu packages, Node.js and the API's npm modules are on the ISO. The
   console's login screen says when it is done and which address to open.
4. In the browser, the first account you create is the **server owner**: it is
   also the server's Linux login (console and SSH, with `sudo`), with the same
   password. Changing that password in HornbillOS changes it for the login too.
   The owner cannot be removed or turned off from the web interface.

## Files

| File | Purpose |
|---|---|
| `build-iso.sh` | Downloads and verifies Ubuntu, builds the bundle, repacks the ISO with xorriso |
| `autoinstall/user-data` | Ubuntu autoinstall answers (`interactive-sections: storage`; no user created) |
| `fetch-debs.py` | Downloads the Ubuntu packages and Node.js missing from Ubuntu's install, checked against Ubuntu's and NodeSource's signing keys, into a flat apt repository on the ISO |
| `firstboot/` | The first-boot service that installs HornbillOS |
| `test-vm.sh` | QEMU test VM: a 32 GB system disk and two 16 GB data disks, all image files |

## Safety

- `build-iso.sh` runs as your user and refuses root. It only writes inside
  `iso/build/`: no mounting, no loop devices, no writing to drives.
- `test-vm.sh` only gives the VM disk image files from `iso/build/vm/`. Your
  computer's own drives are never visible inside the VM.
- Writing the ISO to a USB stick is deliberately not automated. Use Ventoy or
  your desktop's image writer, and check the target device twice.

In the test VM, HornbillOS is at http://localhost:8080 and, once you have
created the first account there, SSH at `ssh -p 2222 <that user>@localhost`. `iso/test-vm.sh reset` deletes the VM.
