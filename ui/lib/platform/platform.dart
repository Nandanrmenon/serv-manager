/// What differs between the web UI and the desktop app (Windows, Linux, macOS).
///
/// Screens use these instead of browser APIs, so the same code runs in both.
/// The web version uses the browser; the native one uses dart:io.
library;

export 'platform_io.dart' if (dart.library.js_interop) 'platform_web.dart';
