import 'package:flutter/foundation.dart';
import '../platform/platform.dart';

import '../api/api_client.dart';
import '../api/models.dart';

/// setup: no accounts yet (create the first admin); wizard: the rest of first-time setup.
enum AppStage { loading, unreachable, setup, wizard, signIn, ready }

/// Top-level app state: is the server reachable, is it set up, who is signed in.
class AppState extends ChangeNotifier {
  AppState(this.api, {this._tokenKey = 'hornbillos.token', this.onSwitchServer}) {
    api.onUnauthorized = _sessionExpired;
  }

  /// Where the sign-in is kept. The desktop app keeps one per server.
  final String _tokenKey;

  final ApiClient api;

  /// The desktop app's way back to its server list; null in the browser,
  /// where the page belongs to one server.
  final VoidCallback? onSwitchServer;

  AppStage stage = AppStage.loading;
  Health? health;
  User? user;

  /// An administrator finished or skipped the setup wizard.
  bool setupComplete = true;

  /// Shown on the sign-in screen after the session ran out.
  String? notice;

  bool get isMock => health?.systemMode == 'mock';

  /// Works out where to start: setup wizard, sign-in, or straight in.
  Future<void> bootstrap() async {
    stage = AppStage.loading;
    notifyListeners();
    try {
      health = await api.health();
    } on ApiException {
      stage = AppStage.unreachable;
      notifyListeners();
      return;
    }

    if (health!.setupRequired) {
      _clearToken();
      stage = AppStage.setup;
    } else {
      final saved = storageGet(_tokenKey);
      if (saved != null) {
        api.token = saved;
        try {
          final (me, complete) = await api.me();
          user = me;
          setupComplete = complete;
          stage = _signedInStage();
        } on ApiException {
          _clearToken();
          stage = AppStage.signIn;
        }
      } else {
        stage = AppStage.signIn;
      }
    }
    notifyListeners();
  }

  Future<void> signIn(String username, String password) async {
    _accept(await api.login(username, password));
  }

  Future<void> createFirstAdmin({
    required String username,
    required String displayName,
    required String password,
  }) async {
    _accept(
      await api.createFirstAdmin(
        username: username,
        displayName: displayName,
        password: password,
      ),
    );
  }

  Future<void> signOut() async {
    try {
      await api.logout();
    } on ApiException {
      // Signing out locally is what matters.
    }
    _clearToken();
    user = null;
    stage = AppStage.signIn;
    notifyListeners();
  }

  void _accept(Session session) {
    api.token = session.token;
    storageSet(_tokenKey, session.token);
    user = session.user;
    setupComplete = session.setupComplete;
    notice = null;
    stage = _signedInStage();
    notifyListeners();
  }

  AppStage _signedInStage() => user!.isAdmin && !setupComplete ? AppStage.wizard : AppStage.ready;

  /// Last step of the wizard (or skip): never show it again.
  Future<void> finishSetup() async {
    await api.completeSetup();
    setupComplete = true;
    stage = AppStage.ready;
    notifyListeners();
  }

  /// After the user renames themselves in settings.
  void updateUser(User updated) {
    user = updated;
    notifyListeners();
  }

  void _sessionExpired() {
    if (stage != AppStage.ready && stage != AppStage.wizard) return;
    _clearToken();
    user = null;
    notice = 'Your session ended. Please sign in again.';
    stage = AppStage.signIn;
    notifyListeners();
  }

  void _clearToken() {
    api.token = null;
    storageRemove(_tokenKey);
  }
}
