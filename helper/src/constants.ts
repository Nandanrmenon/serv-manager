/** Where the storage pool is mounted. Folders live directly inside it. */
export const STORAGE_ROOT = '/srv/storage';

/** Personal folders: /srv/storage/Personal/<username>. */
export const PERSONAL_ROOT = '/srv/storage/Personal';

/** btrfs label that marks a HornbillOS storage pool. */
export const STORAGE_LABEL = 'hornbill-storage';

/** Every Linux account that HornbillOS manages or has adopted is in this group. */
export const USERS_GROUP = 'hornbill-users';

/** Marker in the comment field of Linux accounts HornbillOS created (and may delete). */
export const MANAGED_MARKER = '[hornbillos]';

/**
 * Unix account used for network guests (folders "anyone on my network can view").
 * It has no password and no shell; it can only read folders whose view group it is in.
 */
export const GUEST_USER = 'hornbill-guest';

/**
 * The server owner: the first administrator, created in the browser. Their
 * Linux account can log in (console, SSH) and use sudo, with the same password
 * as HornbillOS. It can never be deleted or locked through HornbillOS.
 */
export const OWNER_FILE = '/etc/hornbillos/owner';

/** Samba's configuration, which HornbillOS owns once sharing is set up. */
export const SAMBA_CONF = '/etc/samba/smb.conf';

/** Present once HornbillOS manages Samba; the installer then leaves it running. */
export const SHARING_MARKER = '/etc/hornbillos/sharing-managed';

/** Mount options for the pool. nofail: a missing drive must never stop the server booting. */
export const MOUNT_OPTIONS = 'defaults,noatime,compress=zstd:1,nofail,x-systemd.device-timeout=10s';

/** Per-folder access groups: hbf<id>-edit and hbf<id>-view. */
export function folderGroup(id: number, level: 'edit' | 'view'): string {
  return `hbf${id}-${level}`;
}

/** The App Store catalog, installed read-only (root-owned). The helper only runs apps described here. */
export const CATALOG_DIR = process.env.HORNBILL_CATALOG_DIR ?? '/usr/share/hornbillos/catalog';

/** Each installed app's compose file, settings and generated secrets (root only). */
export const APPS_DIR = '/var/lib/hornbillos-apps';

/** Each app's own data, on the storage pool: one btrfs subvolume per app. */
export const APPS_DATA_ROOT = '/srv/storage/.apps';

/** System account that apps run as, where their images allow it. */
export const APPS_USER = 'hornbill-apps';

export const BIN = {
  lsblk: '/usr/bin/lsblk',
  findmnt: '/usr/bin/findmnt',
  wipefs: '/usr/sbin/wipefs',
  mkfsBtrfs: '/usr/sbin/mkfs.btrfs',
  btrfs: '/usr/bin/btrfs',
  blkid: '/usr/sbin/blkid',
  udevadm: '/usr/bin/udevadm',
  mount: '/usr/bin/mount',
  umount: '/usr/bin/umount',
  systemctl: '/usr/bin/systemctl',
  getent: '/usr/bin/getent',
  id: '/usr/bin/id',
  useradd: '/usr/sbin/useradd',
  usermod: '/usr/sbin/usermod',
  userdel: '/usr/sbin/userdel',
  groupadd: '/usr/sbin/groupadd',
  groupdel: '/usr/sbin/groupdel',
  gpasswd: '/usr/bin/gpasswd',
  smbpasswd: '/usr/bin/smbpasswd',
  chpasswd: '/usr/sbin/chpasswd',
  mkhomedir: '/usr/sbin/mkhomedir_helper',
  setfacl: '/usr/bin/setfacl',
  chown: '/usr/bin/chown',
  chmod: '/usr/bin/chmod',
  mv: '/usr/bin/mv',
  du: '/usr/bin/du',
  stat: '/usr/bin/stat',
  find: '/usr/bin/find',
  smbd: '/usr/sbin/smbd',
  testparm: '/usr/bin/testparm',
  smbstatus: '/usr/bin/smbstatus',
  ufw: '/usr/sbin/ufw',
  hostnamectl: '/usr/bin/hostnamectl',
  timedatectl: '/usr/bin/timedatectl',
  docker: '/usr/bin/docker',
  aptGet: '/usr/bin/apt-get',
  dpkgQuery: '/usr/bin/dpkg-query',
  journalctl: '/usr/bin/journalctl',
  smartctl: '/usr/sbin/smartctl',
  systemdRun: '/usr/bin/systemd-run',
  install: '/usr/bin/install',
  sha256sum: '/usr/bin/sha256sum',
} as const;

/** Where the API leaves a downloaded update (owned by the hornbillos user). */
export const UPDATE_INBOX = '/var/lib/hornbillos/updates';

/** Root-only: the update being installed, the previous version, and the status file. */
export const UPDATE_DIR = '/var/lib/hornbillos-update';

/** Public key that release updates are signed with (packaging/update-key.pub). */
export const UPDATE_KEY = '/usr/lib/hornbillos/update-key.pub';

/** Runs the install in its own unit, because installing restarts this helper. */
export const UPDATE_UNIT = 'hornbillos-update';
export const UPDATE_SCRIPT = '/usr/lib/hornbillos/bin/hornbillos-update';

/** Transient unit that runs "btrfs device remove", which can take hours. */
export const REMOVE_UNIT = 'hornbillos-storage-remove';

/** The monthly storage check (packaging/systemd); "Check now" starts it too. */
export const SCRUB_UNIT = 'hornbillos-scrub.service';

/**
 * While a mirrored pool runs without one of its drives, this udev rule tells
 * systemd its remaining drives are ready. Without it systemd unmounts the pool
 * again at once. It lives in /run, so it is gone after the next boot.
 */
export const DEGRADED_RULE = '/run/udev/rules.d/65-hornbillos-degraded.rules';
