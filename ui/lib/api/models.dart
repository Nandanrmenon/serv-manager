// Data shapes returned by the HornbillOS API (see backend/src/system/types.ts).

class Health {
  const Health({
    required this.product,
    required this.version,
    required this.setupRequired,
    required this.systemMode,
  });

  final String product;
  final String version;
  final bool setupRequired;

  /// "mock" while developing the UI against fake data, "real" on a server.
  final String systemMode;

  factory Health.fromJson(Map<String, dynamic> json) => Health(
    product: json['product'] as String,
    version: json['version'] as String,
    setupRequired: json['setupRequired'] as bool,
    systemMode: json['systemMode'] as String,
  );
}

class User {
  const User({
    required this.id,
    required this.username,
    required this.displayName,
    required this.isAdmin,
  });

  final int id;
  final String username;
  final String displayName;
  final bool isAdmin;

  String get initials {
    final parts = displayName.trim().split(RegExp(r'\s+'));
    final letters = parts.take(2).map((p) => p.isEmpty ? '' : p[0]).join();
    return (letters.isEmpty ? username.substring(0, 1) : letters).toUpperCase();
  }

  factory User.fromJson(Map<String, dynamic> json) => User(
    id: json['id'] as int,
    username: json['username'] as String,
    displayName: json['displayName'] as String,
    isAdmin: json['isAdmin'] as bool,
  );
}

class Session {
  const Session({required this.token, required this.user});

  final String token;
  final User user;

  factory Session.fromJson(Map<String, dynamic> json) => Session(
    token: json['token'] as String,
    user: User.fromJson(json['user'] as Map<String, dynamic>),
  );
}

class SystemInfo {
  const SystemInfo({
    required this.hostname,
    required this.os,
    required this.kernel,
    required this.cpuModel,
    required this.cpuCores,
    required this.memoryTotal,
    required this.bootTime,
    required this.productVersion,
  });

  final String hostname;
  final String os;
  final String kernel;
  final String cpuModel;
  final int cpuCores;
  final int memoryTotal;
  final DateTime bootTime;
  final String productVersion;

  factory SystemInfo.fromJson(Map<String, dynamic> json) => SystemInfo(
    hostname: json['hostname'] as String,
    os: json['os'] as String,
    kernel: json['kernel'] as String,
    cpuModel: json['cpuModel'] as String,
    cpuCores: json['cpuCores'] as int,
    memoryTotal: (json['memoryTotal'] as num).toInt(),
    bootTime: DateTime.parse(json['bootTime'] as String),
    productVersion: json['productVersion'] as String,
  );
}

class VolumeUsage {
  const VolumeUsage({
    required this.label,
    required this.mountPoint,
    required this.total,
    required this.used,
  });

  final String label;
  final String mountPoint;
  final int total;
  final int used;

  double get fraction => total == 0 ? 0 : used / total;

  factory VolumeUsage.fromJson(Map<String, dynamic> json) => VolumeUsage(
    label: json['label'] as String,
    mountPoint: json['mountPoint'] as String,
    total: (json['total'] as num).toInt(),
    used: (json['used'] as num).toInt(),
  );
}

class SystemStats {
  const SystemStats({
    required this.timestamp,
    required this.uptimeSeconds,
    required this.cpuPercent,
    required this.loadAverage,
    required this.memoryTotal,
    required this.memoryUsed,
    required this.rxPerSecond,
    required this.txPerSecond,
    required this.volumes,
  });

  final DateTime timestamp;
  final int uptimeSeconds;
  final double cpuPercent;
  final List<double> loadAverage;
  final int memoryTotal;
  final int memoryUsed;
  final int rxPerSecond;
  final int txPerSecond;
  final List<VolumeUsage> volumes;

  double get memoryFraction => memoryTotal == 0 ? 0 : memoryUsed / memoryTotal;

  factory SystemStats.fromJson(Map<String, dynamic> json) {
    final memory = json['memory'] as Map<String, dynamic>;
    final network = json['network'] as Map<String, dynamic>;
    return SystemStats(
      timestamp: DateTime.parse(json['timestamp'] as String),
      uptimeSeconds: (json['uptimeSeconds'] as num).toInt(),
      cpuPercent: (json['cpuPercent'] as num).toDouble(),
      loadAverage: (json['loadAverage'] as List)
          .map((v) => (v as num).toDouble())
          .toList(),
      memoryTotal: (memory['total'] as num).toInt(),
      memoryUsed: (memory['used'] as num).toInt(),
      rxPerSecond: (network['rxPerSecond'] as num).toInt(),
      txPerSecond: (network['txPerSecond'] as num).toInt(),
      volumes: (json['volumes'] as List)
          .map((v) => VolumeUsage.fromJson(v as Map<String, dynamic>))
          .toList(),
    );
  }
}

enum DiskKind { hdd, ssd, nvme, usb, virtual, unknown }

class Partition {
  const Partition({
    required this.name,
    required this.size,
    this.fsType,
    this.label,
    this.mountPoint,
  });

  final String name;
  final int size;
  final String? fsType;
  final String? label;
  final String? mountPoint;

  factory Partition.fromJson(Map<String, dynamic> json) => Partition(
    name: json['name'] as String,
    size: (json['size'] as num).toInt(),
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
    required this.isSystem,
    required this.partitions,
  });

  final String name;
  final String path;
  final String model;
  final String serial;
  final int size;
  final DiskKind kind;
  final bool isSystem;
  final List<Partition> partitions;

  bool get isEmpty => partitions.isEmpty;

  factory Disk.fromJson(Map<String, dynamic> json) => Disk(
    name: json['name'] as String,
    path: json['path'] as String,
    model: json['model'] as String,
    serial: json['serial'] as String,
    size: (json['size'] as num).toInt(),
    kind: DiskKind.values.firstWhere(
      (k) => k.name == json['kind'],
      orElse: () => DiskKind.unknown,
    ),
    isSystem: json['isSystem'] as bool,
    partitions: (json['partitions'] as List)
        .map((p) => Partition.fromJson(p as Map<String, dynamic>))
        .toList(),
  );
}
