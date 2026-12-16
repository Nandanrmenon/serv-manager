import 'package:flutter_web_plugins/url_strategy.dart';
import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'api/api_client.dart';
import 'state/app_state.dart';
import 'state/appearance.dart';

void main() {
  usePathUrlStrategy();
  final api = ApiClient();
  final state = AppState(api);
  final appearance = Appearance(api);

  // Each account brings its own appearance; switching accounts switches it.
  int? signedIn;
  state.addListener(() {
    final id = state.user?.id;
    if (id == signedIn) return;
    signedIn = id;
    if (id != null) {
      appearance.loadFromAccount();
    } else {
      appearance.signedOut();
    }
  });

  runApp(HornbillOSApp(state: state, appearance: appearance));
  state.bootstrap();
}
