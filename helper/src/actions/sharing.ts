import { BIN, folderGroup, GUEST_USER, PERSONAL_ROOT, SAMBA_CONF, SHARING_MARKER, STORAGE_ROOT } from '../constants.ts';
import { poolMounted } from '../disks.ts';
import { ActionError, type Sys } from '../sys.ts';
import { bool, FOLDER_NAME, int, onlyKeys, type Params, RESERVED_FOLDER_NAMES, str } from '../validate.ts';
import { HOSTNAME } from './system.ts';
import { action } from './types.ts';

/** Name of the share that shows each person their own private folder. */
export const PERSONAL_SHARE = 'My files';

/** Where files deleted over the network go, inside each share. Emptied after 30 days. */
export const RECYCLE_DIR = 'Recently deleted';

export interface ShareSpec {
  id: number;
  name: string;
  /** Anyone on the network may open it read-only, without a password. */
  guest: boolean;
  /** Macs may use it for Time Machine backups. */
  timeMachine: boolean;
}

export interface SharingConfig {
  hostname: string;
  shares: ShareSpec[];
  personal: boolean;
}

// Samba evaluates % as a variable and treats ; and # at line start as comments;
// folder names (FOLDER_NAME) cannot contain any of those, nor [ ] or newlines.
function line(key: string, value: string): string {
  return `   ${key} = ${value}`;
}

const RECYCLE = [
  line('recycle:repository', RECYCLE_DIR),
  line('recycle:keeptree', 'yes'),
  line('recycle:versions', 'yes'),
  line('recycle:touch_mtime', 'yes'),
  line('recycle:directory_mode', '0770'),
  line('recycle:exclude', '*.tmp,~$*,.DS_Store'),
  line('recycle:exclude_dir', `${RECYCLE_DIR},.TemporaryItems`),
];

/** The complete smb.conf for a configuration. Pure, so it can be tested. */
export function renderSmbConf(config: SharingConfig): string {
  const anyGuest = config.shares.some((s) => s.guest);
  const out = [
    '# Written by HornbillOS. Changes made here are overwritten.',
    '# Manage sharing in the HornbillOS web interface instead.',
    '',
    '[global]',
    line('server string', 'HornbillOS'),
    line('netbios name', config.hostname.toUpperCase()),
    line('workgroup', 'WORKGROUP'),
    line('server role', 'standalone server'),
    line('security', 'user'),
    line('passdb backend', 'tdbsam'),
    // Wrong user names only become a guest when some folder allows guests.
    line('map to guest', anyGuest ? 'Bad User' : 'Never'),
    line('guest account', GUEST_USER),
    line('invalid users', 'root'),
    line('server min protocol', 'SMB2_10'),
    line('disable netbios', 'yes'),
    line('smb ports', '445'),
    line('multicast dns register', 'yes'),
    line('load printers', 'no'),
    line('printing', 'bsd'),
    line('printcap name', '/dev/null'),
    line('disable spoolss', 'yes'),
    line('usershare max shares', '0'),
    line('logging', 'file'),
    line('log file', '/var/log/samba/log.%m'),
    line('max log size', '1000'),
    // Permissions are managed by HornbillOS (folder groups and ACLs), not from Windows.
    line('nt acl support', 'no'),
    line('inherit acls', 'yes'),
    line('create mask', '0770'),
    line('directory mask', '0770'),
    line('map archive', 'no'),
    line('ea support', 'yes'),
    // Macs: Finder metadata, resource forks and Time Machine.
    line('vfs objects', 'catia fruit streams_xattr'),
    line('fruit:metadata', 'stream'),
    line('fruit:model', 'MacSamba'),
    line('fruit:posix_rename', 'yes'),
    line('fruit:veto_appledouble', 'no'),
    line('fruit:nfs_aces', 'no'),
    line('fruit:wipe_intentionally_left_blank_rfork', 'yes'),
    line('fruit:delete_empty_adfiles', 'yes'),
  ];

  for (const share of config.shares) {
    const edit = `+${folderGroup(share.id, 'edit')}`;
    const view = `+${folderGroup(share.id, 'view')}`;
    out.push(
      '',
      `[${share.name}]`,
      line('path', `${STORAGE_ROOT}/${share.name}`),
      line('browseable', 'yes'),
      // The guest account is a member of the view group when guests are allowed.
      line('valid users', `${edit} ${view}`),
      line('read list', view),
      line('write list', edit),
      line('read only', 'yes'),
      line('guest ok', share.guest ? 'yes' : 'no'),
    );
    if (share.timeMachine) {
      // Backups are huge files that change constantly: no recycle bin here.
      out.push(line('fruit:time machine', 'yes'));
    } else {
      out.push(line('vfs objects', 'catia fruit streams_xattr recycle'), ...RECYCLE);
    }
  }

  if (config.personal) {
    out.push(
      '',
      `[${PERSONAL_SHARE}]`,
      line('path', `${PERSONAL_ROOT}/%U`),
      line('browseable', 'yes'),
      line('valid users', '%U'),
      line('read only', 'no'),
      line('guest ok', 'no'),
      line('vfs objects', 'catia fruit streams_xattr recycle'),
      ...RECYCLE,
    );
  }
  return `${out.join('\n')}\n`;
}

function shareParam(value: unknown): ShareSpec {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ActionError('invalid_params', 'Each share must be an object');
  }
  const p = value as Params;
  onlyKeys(p, ['id', 'name', 'guest', 'timeMachine']);
  const name = str(p, 'name', FOLDER_NAME, 'share name');
  if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) throw new ActionError('invalid_params', 'Reserved share name');
  return { id: int(p, 'id', 1, 1_000_000), name, guest: bool(p, 'guest', false), timeMachine: bool(p, 'timeMachine', false) };
}

/** Units that make sharing work and get the server noticed on the network. */
const SERVICES = { smb: 'smbd.service', nmb: 'nmbd.service', avahi: 'avahi-daemon.service' };

/** Ubuntu ships the WS-Discovery service in the wsdd-server package; some systems call it wsdd.service. */
const WSDD_UNITS = ['wsdd-server.service', 'wsdd.service'];

async function unitExists(sys: Sys, unit: string): Promise<boolean> {
  const r = await sys.run(BIN.systemctl, ['list-unit-files', '--no-legend', unit], { allowFail: true });
  return r.stdout.trim().length > 0;
}

async function wsddUnit(sys: Sys): Promise<string | null> {
  for (const unit of WSDD_UNITS) {
    if (await unitExists(sys, unit)) return unit;
  }
  return null;
}

/** Opens the sharing ports if the ufw firewall is switched on. */
async function openFirewall(sys: Sys): Promise<void> {
  if (!(await sys.exists(BIN.ufw))) return;
  const status = await sys.run(BIN.ufw, ['status'], { allowFail: true });
  if (!/^Status: active/m.test(status.stdout)) return;
  for (const rule of ['445/tcp', '3702/udp', '5357/tcp', '5353/udp']) {
    await sys.run(BIN.ufw, ['allow', rule], { allowFail: true });
  }
}

/**
 * Writes the Samba configuration and starts (or stops) sharing. The new file
 * is checked with testparm before it replaces the old one.
 */
export const sharingApply = action({
  mutating: true,
  validate(params) {
    onlyKeys(params, ['enabled', 'hostname', 'shares', 'personal']);
    const list = params.shares;
    if (!Array.isArray(list) || list.length > 500) throw new ActionError('invalid_params', '"shares" must be a list');
    const shares = list.map(shareParam);
    const names = new Set(shares.map((s) => s.name.toLowerCase()));
    if (names.size !== shares.length) throw new ActionError('invalid_params', 'Two shares have the same name');
    if (names.has(PERSONAL_SHARE.toLowerCase())) throw new ActionError('invalid_params', 'Reserved share name');
    return {
      enabled: bool(params, 'enabled'),
      hostname: str(params, 'hostname', HOSTNAME, 'server name'),
      shares,
      personal: bool(params, 'personal', false),
    };
  },
  async run({ enabled, hostname, shares, personal }, sys) {
    if (!(await sys.exists(BIN.smbd))) throw new ActionError('not_installed', 'Samba is not installed');
    // Without storage there is nothing to share.
    const on = enabled && (await poolMounted(sys));
    const conf = renderSmbConf({ hostname, shares: on ? shares : [], personal: on && personal });

    if (!(await sys.exists(`${SAMBA_CONF}.hornbillos-orig`)) && (await sys.exists(SAMBA_CONF))) {
      await sys.writeFile(`${SAMBA_CONF}.hornbillos-orig`, await sys.readFile(SAMBA_CONF), 0o644);
    }
    const candidate = `${SAMBA_CONF}.hornbillos-new`;
    await sys.writeFile(candidate, conf, 0o644);
    const check = await sys.run(BIN.testparm, ['--suppress-prompt', candidate], { allowFail: true });
    if (check.code !== 0) {
      const detail = check.stderr.trim().split('\n').slice(-2).join(' ');
      throw new ActionError('invalid_config', `The sharing settings were not accepted by Samba: ${detail}`);
    }
    await sys.writeFile(SAMBA_CONF, conf, 0o644);
    await sys.writeFile(SHARING_MARKER, 'Samba is managed by HornbillOS.\n', 0o644);

    // HornbillOS uses WS-Discovery (Windows) and mDNS (Macs), not NetBIOS.
    await sys.run(BIN.systemctl, ['disable', '--now', SERVICES.nmb], { allowFail: true });
    const wsdd = await wsddUnit(sys);
    if (on) {
      // Avahi first: Samba announces itself to Macs through it when it starts.
      if (await unitExists(sys, SERVICES.avahi)) {
        await sys.run(BIN.systemctl, ['enable', '--now', SERVICES.avahi], { allowFail: true });
      }
      if (wsdd) await sys.run(BIN.systemctl, ['enable', '--now', wsdd], { allowFail: true });
      await sys.run(BIN.systemctl, ['enable', '--now', SERVICES.smb]);
      // Picks up the new file without dropping open connections.
      await sys.run(BIN.systemctl, ['reload', SERVICES.smb], { allowFail: true });
      await openFirewall(sys);
    } else {
      await sys.run(BIN.systemctl, ['disable', '--now', SERVICES.smb], { allowFail: true });
      if (wsdd) await sys.run(BIN.systemctl, ['disable', '--now', wsdd], { allowFail: true });
    }
    return { running: on };
  },
});

export interface Connection {
  username: string;
  machine: string;
  shares: string[];
}

/** "ipv4:192.168.1.40:51234" or a NetBIOS name, as something a person recognises. */
function machineName(session: Params): string {
  const raw = String(session.remote_machine || session.hostname || '');
  const ip = /^ipv[46]:(.+):\d+$/.exec(raw);
  return (ip ? ip[1]! : raw).replace(/^\[|\]$/g, '');
}

/** Sessions and shares in use, from `smbstatus --json` (Samba 4.16 and later). */
export function parseSmbstatus(json: string): Connection[] {
  let data: { sessions?: Record<string, Params>; tcons?: Record<string, Params> };
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  const sessions = Object.entries(data.sessions ?? {});
  const tcons = Object.values(data.tcons ?? {});
  return sessions
    .map(([id, s]) => ({
      username: String(s.username ?? ''),
      machine: machineName(s),
      shares: [
        ...new Set(
          tcons
            .filter((t) => String(t.session_id) === id && t.service !== 'IPC$')
            .map((t) => String(t.service)),
        ),
      ].sort(),
    }))
    .filter((c) => c.username !== '');
}

export const sharingStatus = action({
  mutating: false,
  validate(params) {
    onlyKeys(params, []);
    return {};
  },
  async run(_params, sys) {
    if (!(await sys.exists(BIN.smbd))) return { installed: false, running: false, connections: [] };
    const active = await sys.run(BIN.systemctl, ['is-active', SERVICES.smb], { allowFail: true });
    const running = active.stdout.trim() === 'active';
    let connections: Connection[] = [];
    if (running) {
      const status = await sys.run(BIN.smbstatus, ['--json'], { allowFail: true, timeoutMs: 10_000 });
      if (status.code === 0) connections = parseSmbstatus(status.stdout);
    }
    return { installed: true, running, connections };
  },
});
