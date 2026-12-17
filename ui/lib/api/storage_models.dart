// Storage, folders, users, settings and jobs (see backend/src/services).

DateTime? _date(Object? value) => value == null ? null : DateTime.parse(value as String);
int _int(Object? value) => (value as num).toInt();

// ---- drives & pool ----------------------------------------------------------

enum DiskKind { hdd, ssd, nvme, usb, virtual, unknown }

/// What a drive is to the user.
enum DiskRole {
  /// HornbillOS runs from it. Never offered for storage.
  system,

  /// Already part of the storage pool.
  storage,

  /// Blank: can be added without asking.
  empty,

  /// Has partitions or a filesystem: adding it erases them.
  hasData,
}

class Partition {
  const Partition({required this.name, required this.size, this.fsType, this.label, this.mountPoint});

  final String name;
  final int size;
  final String? fsType;
  final String? label;
  final String? mountPoint;

  factory Partition.fromJson(Map<String, dynamic> json) => Partition(
    name: json['name'] as String,
    size: _int(json['size']),
    fsType: json['fsType'] as String?,
    label: json['label'] as String?,
    mountPoint: json['mountPoint'] as String?,
  );
}

class Disk {
  const Disk({
    required this.name,
    required this.path,
    required this.model,
    required this.serial,
    required this.size,
    required this.kind,
    required this.role,
    required this.inUse,
    required this.partitions,
    this.health,
  });

  final String name;
  final String path;
  final String model;
  final String serial;
  final int size;
  final DiskKind kind;
  final DiskRole role;

  /// Mounted for something else (e.g. a USB stick in use). Cannot be added.
  final bool inUse;
  final List<Partition> partitions;

  /// What the drive and btrfs say about its condition; null if not known.
  final DriveHealth? health;

  /// Can be added to storage (possibly after confirming an erase).
  bool get canUse => (role == DiskRole.empty || role == DiskRole.hasData) && !inUse;

  factory Disk.fromJson(Map<String, dynamic> json) => Disk(
    name: json['name'] as String,
    path: json['path'] as String,
    model: json['model'] as String,
    serial: json['serial'] as String,
    size: _int(json['size']),
    kind: DiskKind.values.firstWhere((k) => k.name == json['kind'], orElse: () => DiskKind.unknown),
    role: DiskRole.values.firstWhere((r) => r.name == json['role'], orElse: () => DiskRole.hasData),
    inUse: json['inUse'] as bool,
    partitions: (json['partitions'] as List).map((p) => Partition.fromJson(p as Map<String, dynamic>)).toList(),
    health: json['health'] == null ? null : DriveHealth.fromJson(json['health'] as Map<String, dynamic>),
  );
}

/// good: fine. watch: early signs of wear or a loose cable. failing: replace it soon.
/// unknown: the drive does not report its health (USB adapters, virtual drives).
enum HealthStatus { good, watch, failing, unknown }

class DriveHealth {
  const DriveHealth({
    required this.status,
    required this.reasons,
    required this.asleep,
    this.temperature,
    this.powerOnHours,
    this.wear,
  });

  final HealthStatus status;

  /// Plain-language reasons, worst first.
  final List<String> reasons;

  /// Asleep when last asked; the rest is from when it was last awake.
  final bool asleep;
  final int? temperature;
  final int? powerOnHours;

  /// Share of its rated life used (SSDs), in percent.
  final int? wear;

  factory DriveHealth.fromJson(Map<String, dynamic> json) => DriveHealth(
    status: HealthStatus.values.firstWhere((s) => s.name == json['status'], orElse: () => HealthStatus.unknown),
    reasons: (json['reasons'] as List).cast<String>(),
    asleep: json['asleep'] as bool? ?? false,
    temperature: (json['temperature'] as num?)?.toInt(),
    powerOnHours: (json['powerOnHours'] as num?)?.toInt(),
    wear: (json['wear'] as num?)?.toInt(),
  );
}

enum PoolState { none, unavailable, ready }

/// How files are kept on two or more drives.
enum StorageLayout {
  /// Every file on two drives: half the space, survives a drive failure.
  mirror,

  /// Files spread over the drives: all the space, no copies.
  all,
}

class PoolDevice {
  const PoolDevice({required this.devid, required this.path, required this.size, required this.used, required this.errors});

  /// btrfs's number for the drive within the pool.
  final int devid;

  /// Null when the drive is missing.
  final String? path;
  final int size;

  /// Bytes of the pool kept on this drive.
  final int used;
  final int errors;

  bool get missing => path == null;

  factory PoolDevice.fromJson(Map<String, dynamic> json) => PoolDevice(
    devid: _int(json['devid']),
    path: json['path'] as String?,
    size: _int(json['size']),
    used: _int(json['used'] ?? 0),
    errors: _int(json['errors']),
  );
}

class Pool {
  const Pool({
    required this.state,
    this.total = 0,
    this.used = 0,
    this.free = 0,
    this.dataProfile = '',
    this.metadataProfile = '',
    this.missingDevices = false,
    this.degraded = false,
    this.restartNeeded = false,
    this.devicesFound = 0,
    this.totalDevices = 0,
    this.devices = const [],
    this.balancing = false,
    this.balancePercent,
    this.scrubRunning = false,
    this.scrubErrors = false,
    this.lastScrub,
    this.replacing = false,
    this.replacePercent,
    this.removing,
  });

  final PoolState state;
  final int total;
  final int used;
  final int free;

  /// "single", "dup", "raid1", or "mixed" while converting.
  final String dataProfile;
  final String metadataProfile;
  final bool missingDevices;

  /// Opened without one of its drives.
  final bool degraded;

  /// Still open the way it was while a drive was missing, after replacing it:
  /// adding or removing drives waits until the server restarts.
  final bool restartNeeded;

  /// When unavailable: drives found, out of how many.
  final int devicesFound;
  final int totalDevices;
  final List<PoolDevice> devices;
  final bool balancing;
  final int? balancePercent;
  final bool scrubRunning;
  final bool scrubErrors;
  final DateTime? lastScrub;

  /// A drive is being replaced (copying onto the new one).
  final bool replacing;
  final int? replacePercent;

  /// The devid of a drive being removed, if any.
  final int? removing;

  bool get mirrored => dataProfile == 'raid1';

  /// Partly mirrored: converting, or files saved while a drive was missing.
  bool get converting => dataProfile == 'mixed';

  /// Several drives used for space, without copies.
  bool get spread => devices.length >= 2 && dataProfile == 'single';
  bool get ready => state == PoolState.ready;

  /// A change to the drives is running in the background.
  bool get busy => balancing || replacing || removing != null;
  double get fraction => total == 0 ? 0 : used / total;
  int get deviceErrors => devices.fold(0, (sum, d) => sum + d.errors);
  PoolDevice? get missingDevice => devices.where((d) => d.missing).firstOrNull;

  /// Something the user should know about, in plain words; null when healthy.
  String? get problem {
    if (state == PoolState.unavailable) {
      return devicesFound == 0
          ? 'Your storage drives are not connected, so your files cannot be opened. Check their power and cables.'
          : 'Your storage could not be opened. A drive may be disconnected.';
    }
    if (missingDevices) {
      return dataProfile == 'single'
          ? 'A storage drive is missing. Files kept on it cannot be opened until you reconnect it.'
          : 'A storage drive is missing. Your files are safe on the other drive, but there is no second copy until you '
                'replace it.';
    }
    if (deviceErrors > 0 || scrubErrors) {
      return 'A storage drive reported errors. It may be failing; consider replacing it.';
    }
    return null;
  }

  factory Pool.fromJson(Map<String, dynamic> json) {
    final state = PoolState.values.firstWhere((s) => s.name == json['state'], orElse: () => PoolState.none);
    if (state == PoolState.unavailable) {
      return Pool(
        state: state,
        missingDevices: json['missingDevices'] as bool? ?? false,
        devicesFound: _int(json['devicesFound'] ?? 0),
        totalDevices: _int(json['totalDevices'] ?? 0),
      );
    }
    if (state != PoolState.ready) return Pool(state: state);
    final balance = json['balance'] as Map<String, dynamic>;
    final scrub = json['scrub'] as Map<String, dynamic>;
    final replace = json['replace'] as Map<String, dynamic>?;
    final removal = json['removal'] as Map<String, dynamic>?;
    return Pool(
      state: state,
      total: _int(json['total']),
      used: _int(json['used']),
      free: _int(json['free']),
      dataProfile: json['dataProfile'] as String,
      metadataProfile: json['metadataProfile'] as String? ?? '',
      missingDevices: json['missingDevices'] as bool,
      degraded: json['degraded'] as bool? ?? false,
      restartNeeded: json['restartNeeded'] as bool? ?? false,
      devices: (json['devices'] as List).map((d) => PoolDevice.fromJson(d as Map<String, dynamic>)).toList(),
      balancing: balance['running'] as bool,
      balancePercent: (balance['percent'] as num?)?.toInt(),
      scrubRunning: scrub['running'] as bool? ?? false,
      scrubErrors: scrub['errorsFound'] as bool,
      lastScrub: _date(scrub['lastRun']),
      replacing: replace?['running'] as bool? ?? false,
      replacePercent: (replace?['percent'] as num?)?.toInt(),
      removing: removal?['running'] == true ? (removal!['devid'] as num?)?.toInt() : null,
    );
  }
}

class StorageOverview {
  const StorageOverview({required this.pool, required this.disks, this.job});

  final Pool pool;
  final List<Disk> disks;
  final Job? job;

  factory StorageOverview.fromJson(Map<String, dynamic> json) => StorageOverview(
    pool: Pool.fromJson(json['pool'] as Map<String, dynamic>),
    disks: (json['disks'] as List).map((d) => Disk.fromJson(d as Map<String, dynamic>)).toList(),
    job: json['job'] == null ? null : Job.fromJson(json['job'] as Map<String, dynamic>),
  );
}

// ---- jobs -------------------------------------------------------------------

enum JobStatus { running, succeeded, failed }

class Job {
  const Job({
    required this.id,
    required this.title,
    required this.status,
    this.progress,
    this.message,
    this.error,
  });

  final String id;
  final String title;
  final JobStatus status;
  final int? progress;
  final String? message;
  final String? error;

  bool get running => status == JobStatus.running;

  factory Job.fromJson(Map<String, dynamic> json) => Job(
    id: json['id'] as String,
    title: json['title'] as String,
    status: JobStatus.values.firstWhere((s) => s.name == json['status']),
    progress: (json['progress'] as num?)?.toInt(),
    message: json['message'] as String?,
    error: json['error'] as String?,
  );
}

// ---- folders ----------------------------------------------------------------

enum AccessLevel { edit, view }

class AccessEntry {
  const AccessEntry(this.userId, this.level);

  final int userId;
  final AccessLevel level;

  Map<String, dynamic> toJson() => {'userId': userId, 'level': level.name};

  factory AccessEntry.fromJson(Map<String, dynamic> json) =>
      AccessEntry(json['userId'] as int, AccessLevel.values.byName(json['level'] as String));
}

enum FolderKind { shared, personal }

class Folder {
  const Folder({
    required this.id,
    required this.kind,
    required this.name,
    required this.path,
    required this.access,
    this.ownerName,
    this.myAccess,
    this.network = true,
    this.guest = false,
    this.timeMachine = false,
  });

  final int id;
  final FolderKind kind;

  /// Shared: the folder's name. Personal: the owner's username.
  final String name;
  final String path;
  final List<AccessEntry> access;
  final String? ownerName;
  final AccessLevel? myAccess;

  /// Shared on the network (personal folders always are, as "My files").
  final bool network;

  /// Anyone on the network can open it read-only, without signing in.
  final bool guest;

  /// Macs can back up to it with Time Machine.
  final bool timeMachine;

  /// The share name other devices see.
  String get shareName => isPersonal ? 'My files' : name;

  bool get isPersonal => kind == FolderKind.personal;

  /// What to call the folder in the UI.
  String get title => isPersonal ? 'My files' : name;

  factory Folder.fromJson(Map<String, dynamic> json) => Folder(
    id: json['id'] as int,
    kind: FolderKind.values.byName(json['kind'] as String),
    name: json['name'] as String,
    path: json['path'] as String,
    access: (json['access'] as List).map((a) => AccessEntry.fromJson(a as Map<String, dynamic>)).toList(),
    ownerName: (json['owner'] as Map<String, dynamic>?)?['displayName'] as String?,
    myAccess: json['myAccess'] == null ? null : AccessLevel.values.byName(json['myAccess'] as String),
    network: json['network'] as bool? ?? true,
    guest: json['guest'] as bool? ?? false,
    timeMachine: json['timeMachine'] as bool? ?? false,
  );
}

class FolderList {
  const FolderList({required this.storageReady, required this.folders});

  final bool storageReady;
  final List<Folder> folders;

  List<Folder> get shared => folders.where((f) => !f.isPersonal).toList();
}

// ---- users ------------------------------------------------------------------

class UserSummary {
  const UserSummary({
    required this.id,
    required this.username,
    required this.displayName,
    required this.isAdmin,
    required this.disabled,
    this.owner = false,
  });

  final int id;
  final String username;
  final String displayName;
  final bool isAdmin;
  final bool disabled;

  /// Owns the server: also its Linux login (screen, SSH, sudo). Always an active administrator.
  final bool owner;

  String get initials {
    final parts = displayName.trim().split(RegExp(r'\s+'));
    final letters = parts.take(2).map((p) => p.isEmpty ? '' : p[0]).join();
    return (letters.isEmpty ? username.substring(0, 1) : letters).toUpperCase();
  }

  factory UserSummary.fromJson(Map<String, dynamic> json) => UserSummary(
    id: json['id'] as int,
    username: json['username'] as String,
    displayName: json['displayName'] as String,
    isAdmin: json['isAdmin'] as bool,
    disabled: json['disabled'] as bool,
    owner: json['owner'] as bool? ?? false,
  );
}

// ---- settings & activity ----------------------------------------------------

class ServerSettings {
  const ServerSettings({required this.hostname, required this.timezone});

  final String hostname;
  final String timezone;

  factory ServerSettings.fromJson(Map<String, dynamic> json) =>
      ServerSettings(hostname: json['hostname'] as String, timezone: json['timezone'] as String);
}

class ActivityEntry {
  const ActivityEntry({required this.at, required this.message, this.username});

  final DateTime at;
  final String message;
  final String? username;

  factory ActivityEntry.fromJson(Map<String, dynamic> json) => ActivityEntry(
    at: _date(json['at'])!,
    message: json['message'] as String,
    username: json['username'] as String?,
  );
}

// ---- network sharing --------------------------------------------------------

/// How other devices reach the server.
class ConnectInfo {
  const ConnectInfo({required this.enabled, required this.hostname, required this.addresses});

  final bool enabled;
  final String hostname;
  final List<String> addresses;

  factory ConnectInfo.fromJson(Map<String, dynamic> json) => ConnectInfo(
    enabled: json['enabled'] as bool,
    hostname: json['hostname'] as String,
    addresses: (json['addresses'] as List).cast<String>(),
  );
}

class Connection {
  const Connection({required this.username, required this.machine, required this.shares});

  final String username;
  final String machine;
  final List<String> shares;

  factory Connection.fromJson(Map<String, dynamic> json) => Connection(
    username: json['username'] as String,
    machine: json['machine'] as String,
    shares: (json['shares'] as List).cast<String>(),
  );
}

class SharingStatus {
  const SharingStatus({
    required this.connect,
    required this.installed,
    required this.running,
    required this.connections,
    this.problem,
  });

  final ConnectInfo connect;
  final bool installed;
  final bool running;
  final List<Connection> connections;
  final String? problem;

  bool get enabled => connect.enabled;

  factory SharingStatus.fromJson(Map<String, dynamic> json) => SharingStatus(
    connect: ConnectInfo.fromJson(json),
    installed: json['installed'] as bool,
    running: json['running'] as bool,
    connections: (json['connections'] as List).map((c) => Connection.fromJson(c as Map<String, dynamic>)).toList(),
    problem: json['problem'] as String?,
  );
}
