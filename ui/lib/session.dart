import 'package:flutter/foundation.dart';

import 'api/api_client.dart';
import 'state/app_state.dart';
import 'state/appearance.dart';

/// Everything the UI holds for one server: who is signed in and how it looks.
class ServerSession {
  ServerSession(this.api, {String tokenKey = 'hornbillos.token', VoidCallback? onSwitchServer})
    : state = AppState(api, tokenKey: tokenKey, onSwitchServer: onSwitchServer),
      appearance = Appearance(api) {
    state.addListener(_followAccount);
  }

  final ApiClient api;
  final AppState state;
  final Appearance appearance;

  int? _signedIn;

  /// Each account brings its own appearance; switching accounts switches it.
  void _followAccount() {
    final id = state.user?.id;
    if (id == _signedIn) return;
    _signedIn = id;
    if (id != null) {
      appearance.loadFromAccount();
    } else {
      appearance.signedOut();
    }
  }

  void dispose() {
    state.removeListener(_followAccount);
    state.dispose();
    appearance.dispose();
  }
}
