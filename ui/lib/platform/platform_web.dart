import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:web/web.dart' as web;

import 'browsers.dart';

/// False: this is the web UI, served by the server it manages.
const bool isNativeApp = false;

/// Nothing to load: the browser keeps settings in localStorage.
Future<void> initPlatform() async {}

String? storageGet(String key) => web.window.localStorage.getItem(key);

void storageSet(String key, String value) => web.window.localStorage.setItem(key, value);

void storageRemove(String key) => web.window.localStorage.removeItem(key);

/// The desktop layout is only smooth in Chromium browsers (Chrome, Edge, …):
/// Firefox draws Flutter pages far more slowly, so it gets the page layout.
bool get desktopLayoutSupported => isChromium(web.window.navigator.userAgent);

void openInBrowser(Uri uri) => web.window.open(uri.toString(), '_blank');

/// After a HornbillOS update the server has a new interface: load it.
const bool canReloadPage = true;
void reloadPage() => web.window.location.reload();

/// Old zone names some browsers still report, and the names Ubuntu uses.
const _renamed = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Rangoon': 'Asia/Yangon',
  'Europe/Kiev': 'Europe/Kyiv',
  'America/Godthab': 'America/Nuuk',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
};

/// The time zone this computer is in (e.g. "Europe/London"), if it can tell.
String? localTimezone() {
  try {
    final intl = globalContext['Intl'] as JSObject;
    final format = intl.callMethod<JSObject>('DateTimeFormat'.toJS);
    final options = format.callMethod<JSObject>('resolvedOptions'.toJS);
    final zone = (options['timeZone'] as JSString?)?.toDart;
    return zone == null ? null : (_renamed[zone] ?? zone);
  } catch (_) {
    return null;
  }
}
