import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'models.dart';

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

  Future<dynamic> _send(
    String method,
    String path, {
    Map<String, dynamic>? body,
  }) async {
    final request = http.Request(method, _uri(path))..headers.addAll(_headers);
    if (body != null) {
      request.headers['content-type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    final http.Response response;
    try {
      response = await http.Response.fromStream(
        await _http.send(request).timeout(const Duration(seconds: 30)),
      );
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

  Future<Map<String, dynamic>> _get(String path) async =>
      await _send('GET', path) as Map<String, dynamic>;

  Future<Map<String, dynamic>> _post(String path, Map<String, dynamic> body) async =>
      await _send('POST', path, body: body) as Map<String, dynamic>;

  // ---- auth ---------------------------------------------------------------

  Future<Health> health() async => Health.fromJson(await _get('api/health'));

  Future<Session> createFirstAdmin({
    required String username,
    required String displayName,
    required String password,
  }) async => Session.fromJson(
    await _post('api/setup/admin', {
      'username': username,
      'displayName': displayName,
      'password': password,
    }),
  );

  Future<Session> login(String username, String password) async => Session.fromJson(
    await _post('api/auth/login', {'username': username, 'password': password}),
  );

  Future<void> logout() => _send('POST', 'api/auth/logout');

  Future<User> me() async =>
      User.fromJson((await _get('api/auth/me'))['user'] as Map<String, dynamic>);

  // ---- system -------------------------------------------------------------

  Future<SystemInfo> systemInfo() async =>
      SystemInfo.fromJson(await _get('api/system/info'));

  Future<SystemStats> systemStats() async =>
      SystemStats.fromJson(await _get('api/system/stats'));

  Future<List<Disk>> disks() async => ((await _get('api/system/disks'))['disks'] as List)
      .map((d) => Disk.fromJson(d as Map<String, dynamic>))
      .toList();

  /// WebSocket address for a path, matching the API's scheme (ws / wss).
  Uri webSocketUri(String path) {
    final http = _uri(path);
    return http.replace(scheme: http.scheme == 'https' ? 'wss' : 'ws');
  }
}
