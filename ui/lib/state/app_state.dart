import 'package:flutter/foundation.dart';
import 'package:web/web.dart' as web;

import '../api/api_client.dart';
import '../api/models.dart';

enum AppStage { loading, unreachable, setup, signIn, ready }

/// Top-level app state: is the server reachable, is it set up, who is signed in.
class AppState extends ChangeNotifier {
  AppState(this.api) {
    api.onUnauthorized = _sessionExpired;
  }

  static const _tokenKey = 'hornbillos.token';

  final ApiClient api;

  AppStage stage = AppStage.loading;
  Health? health;
  User? user;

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
      final saved = web.window.localStorage.getItem(_tokenKey);
      if (saved != null) {
        api.token = saved;
        try {
          user = await api.me();
          stage = AppStage.ready;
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
    web.window.localStorage.setItem(_tokenKey, session.token);
    user = session.user;
    notice = null;
    stage = AppStage.ready;
    notifyListeners();
  }

  void _sessionExpired() {
    if (stage != AppStage.ready) return;
    _clearToken();
    user = null;
    notice = 'Your session ended. Please sign in again.';
    stage = AppStage.signIn;
    notifyListeners();
  }

  void _clearToken() {
    api.token = null;
    web.window.localStorage.removeItem(_tokenKey);
  }
}
