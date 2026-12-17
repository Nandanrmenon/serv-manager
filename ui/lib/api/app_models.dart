/// App Store data, as GET /api/apps returns it.
library;

enum AppSettingType { port, folder, secret }

class AppSetting {
  const AppSetting({
    required this.key,
    required this.type,
    this.label = '',
    this.description,
    this.defaultPort,
    this.defaultFolder,
    this.editAccess = false,
  });

  final String key;
  final AppSettingType type;
  final String label;
  final String? description;
  final int? defaultPort;
  final String? defaultFolder;

  /// Folder settings: the app may change files (otherwise it can only view them).
  final bool editAccess;

  factory AppSetting.fromJson(Map<String, dynamic> json) {
    final type = AppSettingType.values.byName(json['type'] as String);
    return AppSetting(
      key: json['key'] as String,
      type: type,
      label: json['label'] as String? ?? '',
      description: json['description'] as String?,
      defaultPort: type == AppSettingType.port ? (json['default'] as num?)?.toInt() : null,
      defaultFolder: type == AppSettingType.folder ? json['default'] as String? : null,
      editAccess: json['access'] == 'edit',
    );
  }
}

enum AppStatus { installing, ready, broken }

enum AppRun { running, stopped, partial, missing }

class InstalledApp {
  const InstalledApp({
    required this.status,
    required this.run,
    required this.version,
    required this.settings,
    required this.folders,
    required this.webPort,
    required this.error,
    required this.updateAvailable,
    required this.canUndo,
  });

  final AppStatus status;
  final AppRun run;
  final String? version;

  /// Ports as numbers, folders as folder ids.
  final Map<String, int> settings;

  /// Folder settings: the folder's current name (null if it was deleted).
  final Map<String, String?> folders;
  final int? webPort;
  final String? error;
  final bool updateAvailable;
  final bool canUndo;

  bool get running => run == AppRun.running;

  factory InstalledApp.fromJson(Map<String, dynamic> json) => InstalledApp(
    status: AppStatus.values.byName(json['status'] as String),
    run: AppRun.values.byName(json['run'] as String),
    version: json['version'] as String?,
    settings: {for (final e in (json['settings'] as Map<String, dynamic>).entries) e.key: (e.value as num).toInt()},
    folders: {
      for (final e in (json['folders'] as Map<String, dynamic>).entries)
        e.key: (e.value as Map<String, dynamic>?)?['name'] as String?,
    },
    webPort: (json['webPort'] as num?)?.toInt(),
    error: json['error'] as String?,
    updateAvailable: json['updateAvailable'] as bool,
    canUndo: json['canUndo'] as bool,
  );
}

class StoreApp {
  const StoreApp({
    required this.id,
    required this.name,
    required this.version,
    required this.summary,
    required this.description,
    required this.category,
    required this.icon,
    required this.website,
    required this.isDocker,
    required this.webScheme,
    required this.webPath,
    this.webEmbed = false,
    required this.settings,
    required this.notes,
    required this.updateNotes,
    required this.needsStorage,
    required this.installed,
  });

  final String id;
  final String name;
  final String? version;
  final String summary;
  final String description;
  final String category;
  final String icon;
  final String? website;
  final bool isDocker;
  final String? webScheme;
  final String webPath;

  /// The app's page works inside a desktop window; otherwise it opens in a browser tab.
  final bool webEmbed;
  final List<AppSetting> settings;
  final String? notes;
  final String? updateNotes;
  final bool needsStorage;
  final InstalledApp? installed;

  List<AppSetting> get editableSettings => settings.where((s) => s.type != AppSettingType.secret).toList();

  /// The app's own page, on the address the panel was opened with.
  /// It has a web page of its own (on its port of the server).
  bool get hasWebPage => installed?.webPort != null && webScheme != null;

  /// Its web page, on the same server as [panel] (the HornbillOS address).
  Uri? webUri(Uri panel) {
    final port = installed?.webPort;
    if (port == null || webScheme == null) return null;
    return Uri(scheme: webScheme, host: panel.host, port: port, path: webPath);
  }

  factory StoreApp.fromJson(Map<String, dynamic> json) {
    final web = json['web'] as Map<String, dynamic>?;
    return StoreApp(
      id: json['id'] as String,
      name: json['name'] as String,
      version: json['version'] as String?,
      summary: json['summary'] as String,
      description: json['description'] as String? ?? '',
      category: json['category'] as String? ?? 'tools',
      icon: json['icon'] as String? ?? 'apps',
      website: json['website'] as String?,
      isDocker: json['type'] == 'docker-compose',
      webScheme: web?['scheme'] as String?,
      webPath: web?['path'] as String? ?? '/',
      webEmbed: web?['embed'] as bool? ?? false,
      settings: [for (final s in json['settings'] as List) AppSetting.fromJson(s as Map<String, dynamic>)],
      notes: json['notes'] as String?,
      updateNotes: json['updateNotes'] as String?,
      needsStorage: json['needsStorage'] as bool? ?? false,
      installed: json['installed'] == null ? null : InstalledApp.fromJson(json['installed'] as Map<String, dynamic>),
    );
  }
}

class AppsOverview {
  const AppsOverview({required this.apps, required this.storageReady});

  final List<StoreApp> apps;
  final bool storageReady;

  List<StoreApp> get installed => apps.where((a) => a.installed != null).toList();
  List<StoreApp> get available => apps.where((a) => a.installed == null).toList();

  factory AppsOverview.fromJson(Map<String, dynamic> json) => AppsOverview(
    apps: [for (final a in json['apps'] as List) StoreApp.fromJson(a as Map<String, dynamic>)],
    storageReady: json['storageReady'] as bool,
  );
}
