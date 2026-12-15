import 'dart:js_interop';
import 'dart:js_interop_unsafe';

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

/// The time zone this browser is in (e.g. "Europe/London"), if it can tell.
String? browserTimezone() {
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

/// "America/Argentina/Buenos_Aires" -> "America / Argentina / Buenos Aires".
String timezoneLabel(String zone) => zone.replaceAll('_', ' ').replaceAll('/', ' / ');
