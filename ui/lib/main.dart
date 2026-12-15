import 'package:flutter_web_plugins/url_strategy.dart';
import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'api/api_client.dart';
import 'state/app_state.dart';

void main() {
  usePathUrlStrategy();
  final state = AppState(ApiClient());
  runApp(HornbillOSApp(state: state));
  state.bootstrap();
}
