# HornbillOS

A home server operating system for people who don't want to learn Linux. It is
Ubuntu Server with a friendly web interface: install it, open the address it
shows in a browser, and manage storage, shared folders, apps and users from
there.

The web interface is made for **Chrome and Edge**. Firefox and Safari get the
simpler page layout, because they draw the desktop too slowly. For the full
desktop on any computer there is the **HornbillOS app** for Windows, macOS and
Linux: it finds servers on the local network (or takes an address) and keeps a
separate sign-in for each one.

## How it fits together

```
Browser or desktop app ── Flutter UI (ui/)
             │ HTTPS/JSON + WebSocket
             ▼
           hornbillos            Node API (backend/), runs as the unprivileged
             │                   `hornbillos` user, keeps state in SQLite
             │ Unix socket /run/hornbillos/helper.sock (root:hornbillos 0660)
             ▼
           hornbillos-helper     Root helper (helper/), runs only the actions on
                                 its allowlist (helper/src/actions/index.ts)
```

The API never changes the system directly; anything that needs root is a
helper action with validated parameters. Storage uses btrfs under the hood, but
users only ever see "drives" and "folders".

| Folder | What's in it |
|---|---|
| `backend/` | API server: Fastify, SQLite (`node:sqlite`), sessions, system stats |
| `helper/` | Root helper: no dependencies, one JSON request per line |
| `ui/` | Flutter app built with the [hornbill](https://pub.dev/packages/hornbill) components: the web UI, and the desktop app (`ui/lib/connect/`) |
| `packaging/` | systemd units, the avahi announcement, `install.sh`, and the desktop app's installers (`packaging/desktop/`) |
| `scripts/` | Developer scripts (deploy to a test VM) |
| `catalog/` | App Store: one folder per app, `app.json` + `compose.yml` (see its README) |
| `iso/` | Installer ISO build and a QEMU test VM (see its README) |

## Developing

Needs Node.js 24+ and Flutter 3.50+.

```sh
npm install                 # once, at the repo root
npm run dev                 # API on http://localhost:8080 with sample data
```

During development the API always runs in **mock mode**: a fake server with
sample drives, apps and live-looking stats. It never touches the computer it
runs on, Linux included. Only the installed service (`NODE_ENV=production`) talks
to the real machine; `npm run dev:real` forces it, and is only meant for a test
VM. `HORNBILL_MOCK_SCENARIO=degraded` starts the fake server with a mirror drive
missing, and `=failing` with a drive that is failing, to work on drive recovery.
In a second terminal:

```sh
cd ui
flutter run -d chrome --dart-define=API_URL=http://localhost:8080
```

Browser windows at least 900 × 560 get the desktop (`ui/lib/desktop/`):
windows, taskbar, launcher and widgets, with each account's layout saved on the
server. Smaller screens get the page layout (`ui/lib/shell/`). The same screens
(`ui/lib/screens/`) are used by both; open their dialogs with `showAppDialog`
(`ui/lib/widgets/feedback.dart`) so they stay inside their window.

Only Chromium browsers (Chrome, Edge) get the desktop; others get the page
layout with a dismissible notice. Code that differs between the browser and the
desktop app (stored settings, opening links, the time zone) lives in
`ui/lib/platform/`.

### The desktop app

```sh
cd ui
flutter run -d linux        # or windows, macos
```

The app starts on a connect screen (`ui/lib/connect/`) listing recent servers
and servers that announce `_hornbillos._tcp` over mDNS (avahi on the server,
`packaging/avahi/`). Point it at `http://localhost:8080` for the mock. Its
settings and sign-ins are kept in `~/.config/hornbillos/settings.json`
(`%APPDATA%\HornbillOS` on Windows, `~/Library/Application Support/HornbillOS`
on macOS). Installed apps open in the system browser.

`.github/workflows/desktop-app.yml` builds a Windows installer, a macOS disk
image and a Linux AppImage; push a tag like `app-v1.0.0` to publish a release.
The builds are not code-signed yet, so Windows SmartScreen shows "More info →
Run anyway", and macOS needs System Settings → Privacy & Security → "Open
Anyway" the first time.

`flutter test test/network --run-skipped` checks discovery and sign-in against
a real server; see the comment at the top of that file.

Checks:

```sh
npm run typecheck && npm test          # backend + helper
node scripts/check-catalog.mjs         # every app image pinned and still available
cd ui && flutter analyze && flutter test
```

### Trying it on a real server

The easiest way is the installer ISO in a QEMU VM: `iso/build-iso.sh`, then
`iso/test-vm.sh` (see [iso/README.md](iso/README.md)).

To update a running test server with a new build, use an Ubuntu Server 24.04 VM
(not WSL) with **three virtual disks**: one for the system and two empty ones
for storage. Then from this repo:

```sh
scripts/deploy-vm.sh you@<vm-ip>
```

This builds everything, copies it over SSH, installs Node.js, btrfs-progs, acl and
Samba if needed, sets up the services, and prints the address to open. Logs:
`journalctl -u hornbillos -u hornbillos-helper -f`.

Settings live in `/etc/hornbillos/hornbillos.env`. State is in `/var/lib/hornbillos`.

## Releasing

Once, make the key that signs updates (it never leaves your computer and the
GitHub secret):

```sh
node scripts/make-update-key.mjs ~/hornbillos-update-key.pem   # writes packaging/update-key.pub too
gh secret set HORNBILL_UPDATE_KEY < ~/hornbillos-update-key.pem
git add packaging/update-key.pub && git commit -m "Add the update signing key"
```

Back up the private key: servers only install updates signed with it.

For each release:

```sh
node scripts/set-version.mjs 0.2.0            # backend, helper and the root package
$EDITOR docs/releases/0.2.0.md                # optional: what's new, shown on servers
git commit -am "HornbillOS 0.2.0" && git tag v0.2.0 && git push origin main v0.2.0
```

The **Installer ISO** workflow then publishes the ISO (in parts) and the signed
update (`hornbillos-<version>.tar.gz`, `hornbillos-update.json` and its `.sig`).
Servers find it through `releases/latest`, so desktop-app releases (`app-v*`)
are never marked latest. Servers installed before the key existed have no
`update-key.pub` and cannot check for updates; install the next ISO, or copy
the key to `/usr/lib/hornbillos/update-key.pub`.

## Roadmap

1. **Skeleton:** API, root helper, sign-in, live dashboard, drive list. *(done)*
2. **Setup wizard, users, storage and folders:** btrfs pool (two or more drives mirrored, or
   combined for space), default and personal folders, members and administrators. *(done)*
3. **Network sharing:** SMB for Windows, Mac and phones, found automatically on the
   network; optional guest access, a 30-day "Recently deleted", Time Machine. *(done)*
4. **App Store:** Docker Compose apps and curated apt packages, with pinned
   versions, updates only when an administrator chooses, and automatic undo if
   an update does not start. *(done)*
5. **Installer ISO:** Ubuntu install that asks only for the system disk and an
   account, then boots into the setup wizard. *(first version; being tested)* Still to do:
   a full test run, and a first boot that works without the internet.
6. **Desktop interface:** *(first version, in mock mode)* the web UI becomes a desktop built from hornbill components:
   icons, windows you can move, resize, minimize and maximize, a taskbar along the
   bottom with a launcher, open windows and a tray, and widgets in place of the
   dashboard. Installed apps open in a window, or in a browser tab when they refuse
   to be embedded. Each account's layout is kept on the server. Narrow screens and
   phones keep the current sidebar layout. Firefox and Safari also get the sidebar
   layout; the **HornbillOS desktop app** (Windows, macOS, Linux) brings the desktop
   to any computer and finds servers on the network.
7. **Drive health and recovery:** *(done; tested in a VM)* SMART and btrfs error counts
   turned into a good / watch / failing verdict per drive, storage that opens by itself
   with a mirror drive missing (apps come back on top of it), guided replacement of a
   missing or failing drive, removing a drive when the others have room, and a
   "Check now" storage check. Old drives plugged back in after a replacement are set
   aside, not mounted, and can be erased and reused. After a drive is replaced while
   storage was open without it, storage is reopened normally (apps pause for a few
   seconds): Linux 6.8 crashed removing a drive in that state during testing.
8. **Alerts:** *(done; not yet tried on a real server)* a bell in the taskbar tray
   (and in the page layout's top bar) for failing or worn drives, a missing mirror
   drive, low space, storage-check damage, apps that stopped by themselves, and
   available updates. Each alert clears when its problem goes away. Problems can
   also be sent by email (SMTP) and to phones with ntfy (Settings → Alerts).
9. **HornbillOS updates:** *(done; tested with stand-ins, not yet on a real server)*
   servers check the latest GitHub release twice a day and show it under
   Settings → Updates; it installs only when an administrator chooses. The root
   helper checks the release signature itself, keeps the previous version and a
   copy of the database, and puts both back if the new version does not start.
   Ubuntu keeps installing its own security fixes; HornbillOS says when they need
   a restart.
10. **HTTPS:** a certificate made on first boot; the interface moves to port 443.
