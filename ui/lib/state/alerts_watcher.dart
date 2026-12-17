import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/alert_models.dart';
import '../api/api_client.dart';

/// Keeps the open alerts fresh for the bell: asks the server every minute.
class AlertsWatcher extends ChangeNotifier {
  AlertsWatcher(this._api);

  final ApiClient _api;
  Timer? _timer;
  bool _disposed = false;

  List<Alert> active = const [];

  /// Alerts not dismissed: what the bell counts.
  List<Alert> get shown => active.where((a) => !a.dismissed).toList();

  /// The worst level among the alerts shown, or null when there are none.
  AlertLevel? get worst {
    final levels = shown.map((a) => a.level).toSet();
    for (final level in AlertLevel.values) {
      if (levels.contains(level)) return level;
    }
    return null;
  }

  void start() {
    unawaited(refresh());
    _timer = Timer.periodic(const Duration(minutes: 1), (_) => refresh());
  }

  Future<void> refresh() async {
    try {
      final overview = await _api.alerts();
      if (_disposed) return;
      active = overview.active;
      notifyListeners();
    } on ApiException {
      // The server is restarting or offline: keep what was shown.
    }
  }

  Future<void> dismiss(Alert alert) async {
    active = [for (final a in active) a.id == alert.id ? _dismissed(a) : a];
    notifyListeners();
    try {
      await _api.dismissAlert(alert.id);
    } on ApiException {
      // Shown again at the next refresh.
    }
  }

  static Alert _dismissed(Alert a) => Alert(
    id: a.id,
    key: a.key,
    level: a.level,
    title: a.title,
    message: a.message,
    tool: a.tool,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    dismissed: true,
    resolvedAt: a.resolvedAt,
  );

  @override
  void dispose() {
    _disposed = true;
    _timer?.cancel();
    super.dispose();
  }
}
