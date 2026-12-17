// Alerts (M8) and HornbillOS updates (M9).

enum AlertLevel {
  critical,
  warning,
  info;

  static AlertLevel parse(Object? value) =>
      AlertLevel.values.firstWhere((l) => l.name == value, orElse: () => AlertLevel.info);

  /// How the setting reads: "Problems only", and so on.
  String get sendLabel => switch (this) {
    AlertLevel.critical => 'Only urgent problems',
    AlertLevel.warning => 'Problems',
    AlertLevel.info => 'Problems and news (updates, restarts)',
  };
}

class Alert {
  const Alert({
    required this.id,
    required this.key,
    required this.level,
    required this.title,
    required this.message,
    required this.tool,
    required this.createdAt,
    required this.updatedAt,
    required this.dismissed,
    required this.resolvedAt,
  });

  final int id;
  final String key;
  final AlertLevel level;
  final String title;
  final String message;

  /// Which part of HornbillOS deals with it: storage, apps, dashboard or settings.
  final String? tool;
  final DateTime createdAt;
  final DateTime updatedAt;
  final bool dismissed;
  final DateTime? resolvedAt;

  factory Alert.fromJson(Map<String, dynamic> json) => Alert(
    id: json['id'] as int,
    key: json['key'] as String,
    level: AlertLevel.parse(json['level']),
    title: json['title'] as String,
    message: json['message'] as String,
    tool: json['tool'] as String?,
    createdAt: DateTime.parse(json['createdAt'] as String).toLocal(),
    updatedAt: DateTime.parse(json['updatedAt'] as String).toLocal(),
    dismissed: json['dismissed'] as bool? ?? false,
    resolvedAt: json['resolvedAt'] == null ? null : DateTime.parse(json['resolvedAt'] as String).toLocal(),
  );
}

class AlertsOverview {
  const AlertsOverview({required this.active, required this.recent});

  final List<Alert> active;
  final List<Alert> recent;

  factory AlertsOverview.fromJson(Map<String, dynamic> json) => AlertsOverview(
    active: [for (final a in json['active'] as List) Alert.fromJson(a as Map<String, dynamic>)],
    recent: [for (final a in json['recent'] as List) Alert.fromJson(a as Map<String, dynamic>)],
  );
}

enum EmailSecurity {
  tls('TLS (usually port 465)'),
  starttls('STARTTLS (usually port 587)'),
  none('None (local mail relays only)');

  const EmailSecurity(this.label);
  final String label;
}

class EmailChannel {
  const EmailChannel({
    required this.host,
    required this.port,
    required this.security,
    required this.username,
    required this.from,
    required this.to,
    this.hasPassword = false,
    this.password,
  });

  final String host;
  final int port;
  final EmailSecurity security;
  final String username;
  final String from;
  final String to;
  final bool hasPassword;

  /// Only when changing it; null keeps the saved password.
  final String? password;

  factory EmailChannel.fromJson(Map<String, dynamic> json) => EmailChannel(
    host: json['host'] as String,
    port: json['port'] as int,
    security: EmailSecurity.values.firstWhere((s) => s.name == json['security'], orElse: () => EmailSecurity.starttls),
    username: json['username'] as String? ?? '',
    from: json['from'] as String? ?? '',
    to: json['to'] as String? ?? '',
    hasPassword: json['hasPassword'] as bool? ?? false,
  );

  Map<String, dynamic> toJson() => {
    'host': host,
    'port': port,
    'security': security.name,
    'username': username,
    'from': from,
    'to': to,
    'password': ?password,
  };
}

class NtfyChannel {
  const NtfyChannel({required this.server, required this.topic, this.hasToken = false, this.token});

  final String server;
  final String topic;
  final bool hasToken;

  /// Only when changing it; null keeps the saved token.
  final String? token;

  factory NtfyChannel.fromJson(Map<String, dynamic> json) => NtfyChannel(
    server: json['server'] as String,
    topic: json['topic'] as String,
    hasToken: json['hasToken'] as bool? ?? false,
  );

  Map<String, dynamic> toJson() => {'server': server, 'topic': topic, 'token': ?token};
}

class AlertChannels {
  const AlertChannels({required this.minLevel, this.email, this.ntfy});

  final AlertLevel minLevel;
  final EmailChannel? email;
  final NtfyChannel? ntfy;

  factory AlertChannels.fromJson(Map<String, dynamic> json) => AlertChannels(
    minLevel: AlertLevel.parse(json['minLevel']),
    email: json['email'] == null ? null : EmailChannel.fromJson(json['email'] as Map<String, dynamic>),
    ntfy: json['ntfy'] == null ? null : NtfyChannel.fromJson(json['ntfy'] as Map<String, dynamic>),
  );

  Map<String, dynamic> toJson() => {'minLevel': minLevel.name, 'email': email?.toJson(), 'ntfy': ntfy?.toJson()};
}

// ---- updates ------------------------------------------------------------------

class AvailableUpdate {
  const AvailableUpdate({required this.version, required this.size, required this.notes, required this.published});

  final String version;
  final int size;
  final String notes;
  final DateTime? published;

  factory AvailableUpdate.fromJson(Map<String, dynamic> json) => AvailableUpdate(
    version: json['version'] as String,
    size: json['size'] as int,
    notes: json['notes'] as String? ?? '',
    published: DateTime.tryParse(json['published'] as String? ?? '')?.toLocal(),
  );
}

enum InstallState { idle, downloading, running, done, failed }

class UpdateInstall {
  const UpdateInstall({required this.state, this.from, this.to, this.message, this.percent, this.finishedAt});

  final InstallState state;
  final String? from;
  final String? to;
  final String? message;

  /// While downloading.
  final int? percent;
  final DateTime? finishedAt;

  bool get busy => state == InstallState.downloading || state == InstallState.running;

  factory UpdateInstall.fromJson(Map<String, dynamic> json) => UpdateInstall(
    state: InstallState.values.firstWhere((s) => s.name == json['state'], orElse: () => InstallState.idle),
    from: json['from'] as String?,
    to: json['to'] as String?,
    message: json['message'] as String?,
    percent: json['percent'] as int?,
    finishedAt: DateTime.tryParse(json['finishedAt'] as String? ?? '')?.toLocal(),
  );
}

class UpdateState {
  const UpdateState({
    required this.current,
    required this.configured,
    required this.available,
    required this.lastCheck,
    required this.checkError,
    required this.install,
    required this.restartNeeded,
    required this.restartPackages,
  });

  final String current;
  final bool configured;
  final AvailableUpdate? available;
  final DateTime? lastCheck;
  final String? checkError;
  final UpdateInstall install;
  final bool restartNeeded;
  final List<String> restartPackages;

  factory UpdateState.fromJson(Map<String, dynamic> json) {
    final restart = json['restart'] as Map<String, dynamic>? ?? const {};
    return UpdateState(
      current: json['current'] as String,
      configured: json['configured'] as bool? ?? false,
      available: json['available'] == null ? null : AvailableUpdate.fromJson(json['available'] as Map<String, dynamic>),
      lastCheck: DateTime.tryParse(json['lastCheck'] as String? ?? '')?.toLocal(),
      checkError: json['checkError'] as String?,
      install: UpdateInstall.fromJson(json['install'] as Map<String, dynamic>),
      restartNeeded: restart['needed'] as bool? ?? false,
      restartPackages: (restart['packages'] as List? ?? const []).cast<String>(),
    );
  }
}
