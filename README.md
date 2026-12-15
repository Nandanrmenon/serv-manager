# HornbillOS

A home server operating system for people who don't want to learn Linux. It is
Ubuntu Server with a friendly web interface: install it, open the address it
shows in a browser, and manage storage, shared folders, apps and users from
there.

## How it fits together

```
Browser ── Flutter web UI (ui/)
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
| `ui/` | Flutter web app built with the [hornbill](https://pub.dev/packages/hornbill) components |
| `packaging/` | systemd units and `install.sh` |
| `scripts/` | Developer scripts (deploy to a test VM) |
| `catalog/` | App Store definitions (milestone 4) |
| `iso/` | Installer ISO build (milestone 5) |

## Developing

Needs Node.js 24+ and Flutter 3.50+.

```sh
npm install                 # once, at the repo root
npm run dev                 # API on http://localhost:8080 with sample data
```

On Windows and macOS the API runs in **mock mode**: a fake server with sample
drives and live-looking stats, so the UI can be built without Linux. In a second
terminal:

```sh
cd ui
flutter run -d chrome --dart-define=API_URL=http://localhost:8080
```

Checks:

```sh
npm run typecheck && npm test          # backend + helper
cd ui && flutter analyze && flutter test
```

### Trying it on a real server

Use an Ubuntu Server 24.04 VM (not WSL). Give it **three virtual disks**: one for
the system and two empty ones for storage. Then from this repo:

```sh
scripts/deploy-vm.sh you@<vm-ip>
```

This builds everything, copies it over SSH, installs Node.js, btrfs-progs, acl and
Samba if needed, sets up the services, and prints the address to open. Logs:
`journalctl -u hornbillos -u hornbillos-helper -f`.

Settings live in `/etc/hornbillos/hornbillos.env`. State is in `/var/lib/hornbillos`.

## Roadmap

1. **Skeleton:** API, root helper, sign-in, live dashboard, drive list. *(done)*
2. **Setup wizard, users, storage and folders:** btrfs pool (two or more drives mirrored, or
   combined for space), default and personal folders, members and administrators. *(done)*
3. **Network sharing:** SMB for Windows, Mac and phones, found automatically on the
   network; optional guest access, a 30-day "Recently deleted", Time Machine. *(done)*
4. App Store: Docker Compose apps and curated apt packages.
5. Installer ISO: unattended Ubuntu install that boots into the setup wizard.
