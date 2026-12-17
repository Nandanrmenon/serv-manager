import 'dart:convert';
import 'dart:io';

import 'package:url_launcher/url_launcher.dart';

/// True: this is the desktop app, which connects to a server over the network.
const bool isNativeApp = true;

Map<String, String> _store = {};
File? _file;

/// Loads the app's settings (servers, sign-ins, appearance) before the UI starts.
Future<void> initPlatform() async {
  final file = File('${_configDir()}${Platform.pathSeparator}settings.json');
  _file = file;
  try {
    final data = jsonDecode(await file.readAsString());
    if (data is Map) _store = data.map((k, v) => MapEntry('$k', '$v'));
  } on Object {
    _store = {}; // First run, or a file that cannot be read: start afresh.
  }
}

String? storageGet(String key) => _store[key];

void storageSet(String key, String value) {
  _store[key] = value;
  _save();
}

void storageRemove(String key) {
  if (_store.remove(key) != null) _save();
}

void _save() {
  final file = _file;
  if (file == null) return;
  try {
    file.parent.createSync(recursive: true);
    // Write a temporary file and rename it, so a crash never leaves half a file.
    final temp = File('${file.path}.tmp')..writeAsStringSync(jsonEncode(_store), flush: true);
    temp.renameSync(file.path);
    // Sign-in tokens are in here: only this user may read it.
    if (!Platform.isWindows) Process.runSync('chmod', ['600', file.path]);
  } on FileSystemException {
    // Settings are a convenience; the app keeps working without them.
  }
}

/// Where each system keeps per-user app settings.
String _configDir() {
  final env = Platform.environment;
  final home = env['HOME'] ?? env['USERPROFILE'] ?? '.';
  if (Platform.isWindows) return '${env['APPDATA'] ?? home}\\HornbillOS';
  if (Platform.isMacOS) return '$home/Library/Application Support/HornbillOS';
  final xdg = env['XDG_CONFIG_HOME'];
  return '${xdg != null && xdg.isNotEmpty ? xdg : '$home/.config'}/hornbillos';
}

/// The app always has room for windows.
bool get desktopLayoutSupported => true;

/// The desktop app carries its own interface; it is updated with the app.
const bool canReloadPage = false;
void reloadPage() {}

void openInBrowser(Uri uri) {
  launchUrl(uri, mode: LaunchMode.externalApplication);
}

/// The time zone this computer is in (e.g. "Europe/London"), if it can tell.
/// Linux and macOS link /etc/localtime to it; Windows uses its own names, so
/// there the setup wizard simply asks.
String? localTimezone() {
  try {
    if (Platform.isWindows) return null;
    final target = Link('/etc/localtime').targetSync();
    final at = target.indexOf('zoneinfo/');
    return at < 0 ? null : target.substring(at + 'zoneinfo/'.length);
  } on FileSystemException {
    return null;
  }
}
