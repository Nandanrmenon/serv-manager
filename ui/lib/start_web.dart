import 'package:flutter_web_plugins/url_strategy.dart';
import 'package:material_ui/material_ui.dart';

import 'api/api_client.dart';
import 'app.dart';
import 'session.dart';

/// In the browser the server that served the page is the one to manage.
void start() {
  usePathUrlStrategy();
  final session = ServerSession(ApiClient());
  runApp(HornbillOSApp(state: session.state, appearance: session.appearance));
  session.state.bootstrap();
}
