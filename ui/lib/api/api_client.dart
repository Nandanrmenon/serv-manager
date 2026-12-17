import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'alert_models.dart';
import 'app_models.dart';
import 'models.dart';
import 'storage_models.dart';

/// Where the API lives.
///
/// In production the backend serves this app, so the API is on the same
/// origin. During development (`flutter run -d chrome`) pass the backend's
/// address: `--dart-define=API_URL=http://localhost:8080`.
Uri apiBaseUri() {
  const override = String.fromEnvironment('API_URL');
  return override.isNotEmpty ? Uri.parse(override) : Uri.base.resolve('/');
}

class ApiException implements Exception {
  ApiException(this.statusCode, this.code, this.message);

  final int statusCode;
  final String code;
  final String message;

  bool get isUnauthorized => statusCode == 401;

  @override
  String toString() => message;
}

class ApiClient {
  ApiClient({Uri? baseUri, http.Client? httpClient})
    : baseUri = baseUri ?? apiBaseUri(),
      _http = httpClient ?? http.Client();

  final Uri baseUri;
  final http.Client _http;

  /// Session token, set after login. Sent as a bearer token.
  String? token;

  /// Called when the server says the session is no longer valid.
  void Function()? onUnauthorized;

  Uri _uri(String path) => baseUri.resolve(path);

  Map<String, String> get _headers => {
    'accept': 'application/json',
    if (token != null) 'authorization': 'Bearer $token',
  };

  Future<dynamic> _send(String method, String path, {Map<String, dynamic>? body}) async {
    final request = http.Request(method, _uri(path))..headers.addAll(_headers);
    if (body != null) {
      request.headers['content-type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    final http.Response response;
    try {
      response = await http.Response.fromStream(await _http.send(request).timeout(const Duration(seconds: 30)));
    } on TimeoutException {
      throw ApiException(0, 'timeout', 'The server took too long to answer.');
    } catch (_) {
      throw ApiException(0, 'offline', 'Cannot reach the server. Is it on?');
    }

    final decoded = response.body.isEmpty ? null : jsonDecode(response.body);
    if (response.statusCode >= 200 && response.statusCode < 300) return decoded;

    final error = decoded is Map<String, dynamic> ? decoded : const {};
    final exception = ApiException(
      response.statusCode,
      error['error'] as String? ?? 'http_${response.statusCode}',
      error['message'] as String? ?? 'Something went wrong (${response.statusCode}).',
    );
    if (exception.isUnauthorized && token != null) onUnauthorized?.call();
    throw exception;
  }

  Future<Map<String, dynamic>> _get(String path) async => await _send('GET', path) as Map<String, dynamic>;

  Future<Map<String, dynamic>> _post(String path, [Map<String, dynamic> body = const {}]) async =>
      (await _send('POST', path, body: body) as Map<String, dynamic>?) ?? const {};

  Future<Map<String, dynamic>> _patch(String path, Map<String, dynamic> body) async =>
      await _send('PATCH', path, body: body) as Map<String, dynamic>;

  Future<Map<String, dynamic>> _put(String path, Map<String, dynamic> body) async =>
      await _send('PUT', path, body: body) as Map<String, dynamic>;

  Future<Map<String, dynamic>?> _delete(String path, Map<String, dynamic> body) async =>
      await _send('DELETE', path, body: body) as Map<String, dynamic>?;

  // ---- auth ---------------------------------------------------------------

  Future<Health> health() async => Health.fromJson(await _get('api/health'));

  Future<Session> createFirstAdmin({
    required String username,
    required String displayName,
    required String password,
  }) async => Session.fromJson(
    await _post('api/setup/admin', {'username': username, 'displayName': displayName, 'password': password}),
  );

  Future<Session> login(String username, String password) async =>
      Session.fromJson(await _post('api/auth/login', {'username': username, 'password': password}));

  Future<void> logout() => _send('POST', 'api/auth/logout');

  /// The signed-in user, and whether the setup wizard has been finished.
  Future<(User, bool)> me() async {
    final json = await _get('api/auth/me');
    return (User.fromJson(json['user'] as Map<String, dynamic>), json['setupComplete'] as bool);
  }

  Future<void> changePassword(String current, String next) =>
      _post('api/auth/password', {'currentPassword': current, 'newPassword': next});

  // ---- system -------------------------------------------------------------

  Future<SystemInfo> systemInfo() async => SystemInfo.fromJson(await _get('api/system/info'));

  Future<SystemStats> systemStats() async => SystemStats.fromJson(await _get('api/system/stats'));

  // ---- storage ------------------------------------------------------------

  /// [refreshHealth] asks the drives for their health now, instead of the last answer (up to 10 minutes old).
  Future<StorageOverview> storage({bool refreshHealth = false}) async =>
      StorageOverview.fromJson(await _get(refreshHealth ? 'api/storage?refresh=1' : 'api/storage'));

  /// Copies everything from pool drive [devid] (missing or failing) onto [device].
  Future<Job> replaceDisk(int devid, String device, {bool confirmErase = false}) async => Job.fromJson(
    (await _post('api/storage/replace', {
          'devid': devid,
          'device': device,
          if (confirmErase) 'confirmErase': 'ERASE',
        }))['job']
        as Map<String, dynamic>,
  );

  /// Takes pool drive [devid] out of storage, moving its files onto the others.
  Future<Job> removeDisk(int devid) async =>
      Job.fromJson((await _send('DELETE', 'api/storage/devices/$devid') as Map<String, dynamic>)['job'] as Map<String, dynamic>);

  /// Makes copies of files that are kept only once (after running without a drive).
  Future<Job> restoreMirror() async => Job.fromJson((await _post('api/storage/mirror'))['job'] as Map<String, dynamic>);

  /// Starts the storage check now.
  Future<void> scrubStorage() async => _send('POST', 'api/storage/scrub', body: const {});

  Future<Job> setupStorage(
    List<String> devices, {
    bool confirmErase = false,
    StorageLayout layout = StorageLayout.mirror,
  }) async => Job.fromJson(
    (await _post('api/storage/setup', {
          'devices': devices,
          'layout': layout.name,
          if (confirmErase) 'confirmErase': 'ERASE',
        }))['job']
        as Map<String, dynamic>,
  );

  Future<Job> addDisk(String device, {bool confirmErase = false, StorageLayout layout = StorageLayout.mirror}) async =>
      Job.fromJson(
        (await _post('api/storage/disks', {
              'device': device,
              'layout': layout.name,
              if (confirmErase) 'confirmErase': 'ERASE',
            }))['job']
            as Map<String, dynamic>,
      );

  Future<Job> job(String id) async => Job.fromJson((await _get('api/jobs/$id'))['job'] as Map<String, dynamic>);

  // ---- folders ------------------------------------------------------------

  Future<FolderList> folders() async {
    final json = await _get('api/folders');
    return FolderList(
      storageReady: json['storageReady'] as bool,
      folders: (json['folders'] as List).map((f) => Folder.fromJson(f as Map<String, dynamic>)).toList(),
    );
  }

  Future<Folder> createFolder(String name, List<AccessEntry> access) async => Folder.fromJson(
    (await _post('api/folders', {
          'name': name,
          'access': [for (final a in access) a.toJson()],
        }))['folder']
        as Map<String, dynamic>,
  );

  Future<Folder> updateFolder(
    int id, {
    String? name,
    List<AccessEntry>? access,
    bool? network,
    bool? guest,
    bool? timeMachine,
  }) async => Folder.fromJson(
    (await _patch('api/folders/$id', {
          'name': ?name,
          if (access != null) 'access': [for (final a in access) a.toJson()],
          'network': ?network,
          'guest': ?guest,
          'timeMachine': ?timeMachine,
        }))['folder']
        as Map<String, dynamic>,
  );

  Future<int> folderSize(int id) async => ((await _get('api/folders/$id/size'))['bytes'] as num).toInt();

  Future<void> deleteFolder(int id, String confirmName) => _delete('api/folders/$id', {'confirmName': confirmName});

  // ---- preferences ----------------------------------------------------------

  /// One of this account's saved preferences ("desktop" or "appearance"), or null before it was first saved.
  Future<Map<String, dynamic>?> prefs(String key) async =>
      (await _get('api/me/prefs/$key'))['value'] as Map<String, dynamic>?;

  Future<void> savePrefs(String key, Map<String, dynamic> value) async {
    await _send('PUT', 'api/me/prefs/$key', body: value);
  }

  // ---- apps ---------------------------------------------------------------

  Future<AppsOverview> apps() async => AppsOverview.fromJson(await _get('api/apps'));

  Job _job(Map<String, dynamic> json) => Job.fromJson(json['job'] as Map<String, dynamic>);

  Future<Job> installApp(String id, Map<String, int> settings) async =>
      _job(await _post('api/apps/$id/install', {'settings': settings}));

  Future<Job> changeAppSettings(String id, Map<String, int> settings) async =>
      _job(await _put('api/apps/$id/settings', {'settings': settings}));

  Future<Job> updateApp(String id) async => _job(await _post('api/apps/$id/update'));

  Future<Job> undoAppUpdate(String id) async => _job(await _post('api/apps/$id/undo-update'));

  Future<void> setAppRunning(String id, {required bool running}) => _post('api/apps/$id/${running ? 'start' : 'stop'}');

  Future<String> appLog(String id) async => (await _get('api/apps/$id/log'))['text'] as String;

  Future<Job> removeApp(String id, {required bool deleteData}) async =>
      _job((await _delete('api/apps/$id', {'deleteData': deleteData}))!);

  // ---- sharing ------------------------------------------------------------

  Future<SharingStatus> sharing() async =>
      SharingStatus.fromJson((await _get('api/sharing'))['sharing'] as Map<String, dynamic>);

  Future<SharingStatus> setSharing({required bool enabled}) async =>
      SharingStatus.fromJson((await _put('api/sharing', {'enabled': enabled}))['sharing'] as Map<String, dynamic>);

  Future<ConnectInfo> connectInfo() async =>
      ConnectInfo.fromJson((await _get('api/sharing/connect'))['connect'] as Map<String, dynamic>);

  // ---- users --------------------------------------------------------------

  Future<List<UserSummary>> users() async =>
      ((await _get('api/users'))['users'] as List).map((u) => UserSummary.fromJson(u as Map<String, dynamic>)).toList();

  Future<UserSummary> createUser({
    required String username,
    required String displayName,
    required String password,
    required bool isAdmin,
    required Map<int, AccessLevel> access,
  }) async => UserSummary.fromJson(
    (await _post('api/users', {
          'username': username,
          'displayName': displayName,
          'password': password,
          'isAdmin': isAdmin,
          'access': [
            for (final e in access.entries) {'folderId': e.key, 'level': e.value.name},
          ],
        }))['user']
        as Map<String, dynamic>,
  );

  Future<UserSummary> updateUser(int id, {String? displayName, bool? isAdmin, bool? disabled}) async =>
      UserSummary.fromJson(
        (await _patch('api/users/$id', {
              'displayName': ?displayName,
              'isAdmin': ?isAdmin,
              'disabled': ?disabled,
            }))['user']
            as Map<String, dynamic>,
      );

  Future<void> resetPassword(int id, String password) => _post('api/users/$id/password', {'password': password});

  /// Returns the name of the shared folder the user's files were moved to, if kept.
  Future<String?> deleteUser(int id, {required bool keepFiles}) async =>
      (await _delete('api/users/$id', {'keepFiles': keepFiles}))?['keptAs'] as String?;

  // ---- settings -----------------------------------------------------------

  Future<ServerSettings> settings() async =>
      ServerSettings.fromJson((await _get('api/settings'))['settings'] as Map<String, dynamic>);

  /// Every time zone, or with [search] the server's best matches (at most 50).
  Future<List<String>> timezones({String? search}) async {
    final query = search == null || search.trim().isEmpty ? '' : '?q=${Uri.encodeQueryComponent(search.trim())}';
    return ((await _get('api/settings/timezones$query'))['timezones'] as List).cast<String>();
  }

  Future<ServerSettings> updateSettings({String? hostname, String? timezone}) async => ServerSettings.fromJson(
    (await _put('api/settings', {'hostname': ?hostname, 'timezone': ?timezone}))['settings'] as Map<String, dynamic>,
  );

  Future<void> completeSetup() => _post('api/setup/complete');

  Future<List<ActivityEntry>> activity() async => ((await _get('api/activity'))['entries'] as List)
      .map((e) => ActivityEntry.fromJson(e as Map<String, dynamic>))
      .toList();

  // ---- alerts -------------------------------------------------------------

  Future<AlertsOverview> alerts() async => AlertsOverview.fromJson(await _get('api/alerts'));

  Future<void> dismissAlert(int id) => _post('api/alerts/$id/dismiss');

  Future<AlertChannels> alertChannels() async =>
      AlertChannels.fromJson((await _get('api/alerts/channels'))['channels'] as Map<String, dynamic>);

  Future<AlertChannels> saveAlertChannels(AlertChannels channels) async =>
      AlertChannels.fromJson((await _put('api/alerts/channels', channels.toJson()))['channels'] as Map<String, dynamic>);

  /// Sends a test alert through 'email' or 'ntfy'; throws with what went wrong.
  Future<void> testAlert(String channel) => _post('api/alerts/test', {'channel': channel});

  // ---- updates ------------------------------------------------------------

  Future<UpdateState> updates() async =>
      UpdateState.fromJson((await _get('api/updates'))['updates'] as Map<String, dynamic>);

  Future<UpdateState> checkForUpdates() async =>
      UpdateState.fromJson((await _post('api/updates/check'))['updates'] as Map<String, dynamic>);

  Future<UpdateState> installUpdate() async =>
      UpdateState.fromJson((await _post('api/updates/install'))['updates'] as Map<String, dynamic>);

  /// Restarts the whole server a few seconds from now.
  Future<void> restartServer() => _post('api/system/restart');

  /// WebSocket address for a path, matching the API's scheme (ws / wss).
  Uri webSocketUri(String path) {
    final http = _uri(path);
    return http.replace(scheme: http.scheme == 'https' ? 'wss' : 'ws');
  }
}
