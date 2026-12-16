# App catalog

The apps offered in the HornbillOS App Store. One folder per app; the folder name
is the app's id (`a-z`, `0-9` and `-`). The installer copies this folder to
`/usr/share/hornbillos/catalog`, owned by root. The root helper reads manifests
only from there, so the API can choose an app and its settings, never what runs.

## `app.json`

```jsonc
{
  "id": "jellyfin",                     // same as the folder name
  "name": "Jellyfin",
  "version": "12.4",                    // Docker apps: the exact version compose.yml installs
  "summary": "One line for the app card.",
  "description": "A short paragraph for the details dialog.",
  "category": "media",                  // media | photos | files | home | tools
  "icon": "movie",                      // a name the UI knows (see ui/lib/screens/apps/app_icon.dart)
  "website": "https://jellyfin.org",
  "type": "docker-compose",             // or "apt"
  "web": { "port": "port", "path": "/", "embed": true },  // where "Open" goes; or { "fixedPort": 9090, "scheme": "https" }
                                        // embed: opens inside a desktop window. Only set it after checking
                                        // the app allows being framed (no X-Frame-Options / frame-ancestors
                                        // block) and signing in works there; otherwise it opens in a browser tab.
  "fixedPorts": [22000],                // other ports the app always uses (checked for conflicts)
  "dataDirs": ["config", "cache"],      // created inside the app's data folder before the first start
  "settings": [
    { "key": "port", "type": "port", "label": "Web page port", "default": 8096 },
    { "key": "media", "type": "folder", "label": "Media folder", "default": "Media", "access": "view" },
    { "key": "db_password", "type": "secret" }
  ],
  "notes": "Shown after installing: what to do on first visit.",
  "updateNotes": "Shown before updating: what changes for the user.",
  "apt": { "packages": ["cockpit"], "services": ["cockpit.socket"] }   // apt apps only
}
```

Setting types:

| Type | User sees | In `compose.yml` |
|---|---|---|
| `port` | a number, 1024–65535 | `${PORT}` (the key in capitals) |
| `folder` | a shared folder; `access` is `view` (read only) or `edit` | `${MEDIA}` = its path, `${MEDIA_GID}` = the group that may open it |
| `secret` | nothing | `${DB_PASSWORD}`: made up on install and kept on the server |

Always available: `${APP_DATA}` (the app's own folder on the storage drives),
`${APP_UID}` / `${APP_GID}` (the `hornbill-apps` account) and `${TZ}`.

## Versions and updates

Apps must never change under people's feet, so:

- Every image is pinned to an exact version **and** its digest:
  `docker.io/jellyfin/jellyfin:12.4.20261026-211555@sha256:…`. Never `latest`,
  `stable` or a bare major version. `node scripts/check-catalog.mjs` checks this
  (run it before every release); `--pin` adds missing digests.
- An installed app keeps its own copy of its `compose.yml`. Restarting it,
  changing its settings or renaming its folders never changes its version.
- When the catalog moves an app to a new version, bump `version`, update the
  images, and describe what changes in `updateNotes` (data migrations, removed
  features, anything people must do). The Apps page then offers **Update**.
- Updating snapshots the app's data first (btrfs, on the storage drives). If
  the new version does not start and keep running, HornbillOS puts the old
  version and its data back by itself; people can also choose **Undo update**.
- Test an update on a VM with real data from the previous version before
  shipping it. For apps with a database (Immich), copy the database image
  from the app's own release compose file: they must match.

apt apps (`type: apt`) come from Ubuntu's stable archive and get Ubuntu's
security fixes automatically; Ubuntu does not ship breaking changes within a
release, so they have no `version`.

## `compose.yml` rules

- Mount folders with the long `type: bind` syntax. Unlike the short syntax it
  never creates a missing source, so if the storage drives are not mounted the
  app fails to start instead of writing into the system disk.
- Mount folders with `access: view` as `read_only: true`.
- Where the image allows it, run as `user: "${APP_UID}:${APP_GID}"` and add the
  folder groups with `group_add`, so the app can only open the folders it was given.
- Name the published port `${PORT}` (or the setting's key) so people can change it.
- `restart: unless-stopped`.
