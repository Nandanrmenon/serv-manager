/// Starts the browser app or the desktop app.
library;

export 'start_io.dart' if (dart.library.js_interop) 'start_web.dart';
