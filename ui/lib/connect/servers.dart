import 'dart:async';
import 'dart:convert';

import '../api/api_client.dart';
import '../platform/platform.dart';

/// A server the desktop app has connected to before.
class SavedServer {
  const SavedServer({required this.name, required this.url});

  final String name;
  final Uri url;

  Map<String, String> toJson() => {'name': name, 'url': url.toString()};

  static SavedServer? fromJson(Object? json) {
    if (json is! Map) return null;
    final url = parseServerAddress('${json['url']}');
    if (url == null) return null;
    final name = json['name'];
    return SavedServer(name: name is String && name.isNotEmpty ? name : url.host, url: url);
  }
}

const _serversKey = 'hornbillos.servers';

/// Remembered servers, the most recently used first.
List<SavedServer> loadServers() {
  final raw = storageGet(_serversKey);
  if (raw == null) return [];
  try {
    final list = jsonDecode(raw);
    if (list is! List) return [];
    return [for (final item in list) ?SavedServer.fromJson(item)];
  } on FormatException {
    return [];
  }
}

void _store(List<SavedServer> servers) => storageSet(_serversKey, jsonEncode([for (final s in servers) s.toJson()]));

/// Puts [server] first in the list, replacing an older entry for the same address.
void rememberServer(SavedServer server) => _store([server, ...loadServers().where((s) => s.url != server.url)]);

/// Forgets [url], and the sign-in kept for it.
void forgetServer(Uri url) {
  _store(loadServers().where((s) => s.url != url).toList());
  storageRemove(serverTokenKey(url));
}

/// Each server keeps its own sign-in.
String serverTokenKey(Uri url) => 'hornbillos.token@$url';

/// Turns what someone typed ("nas", "192.168.1.20:8080", "http://nas.local/")
/// into the server's base address, or null when it is not an address.
Uri? parseServerAddress(String input) {
  var text = input.trim();
  if (text.isEmpty) return null;
  if (!text.contains('://')) text = 'http://$text';
  final uri = Uri.tryParse(text);
  if (uri == null || uri.host.isEmpty) return null;
  if (uri.scheme != 'http' && uri.scheme != 'https') return null;
  return Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null, path: '/');
}

/// Asks [url] whether it is a HornbillOS server. Returns null when it is,
/// otherwise a sentence saying what went wrong.
Future<String?> checkServer(Uri url) async {
  final api = ApiClient(baseUri: url);
  try {
    final health = await api.health().timeout(const Duration(seconds: 6));
    if (health.product != 'HornbillOS') return '${url.authority} is not a HornbillOS server.';
    return null;
  } on TimeoutException {
    return '${url.authority} did not answer.';
  } on ApiException {
    return 'Cannot reach ${url.authority}. Check the address and that the server is on.';
  } on Object {
    // A web page or some other service answered instead.
    return '${url.authority} is not a HornbillOS server.';
  }
}
