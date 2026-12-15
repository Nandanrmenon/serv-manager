import 'dart:async';
import 'dart:convert';

import 'package:web_socket_channel/web_socket_channel.dart';

import 'api_client.dart';
import 'models.dart';

/// Live system stats over a WebSocket, reconnecting when the link drops.
///
/// Keeps the last [historyLength] samples so the dashboard can draw trends.
class StatsStream {
  StatsStream(this._api, {this.historyLength = 30});

  final ApiClient _api;
  final int historyLength;

  final _controller = StreamController<List<SystemStats>>.broadcast();
  final List<SystemStats> _history = [];
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _subscription;
  Timer? _retry;
  bool _closed = false;

  /// Emits the full history (oldest first) after every new sample.
  Stream<List<SystemStats>> get history => _controller.stream;

  List<SystemStats> get current => List.unmodifiable(_history);

  void start() {
    if (_closed || _channel != null) return;
    final channel = WebSocketChannel.connect(_api.webSocketUri('api/ws/stats'));
    _channel = channel;
    channel.ready.then((_) {
      channel.sink.add(jsonEncode({'token': _api.token}));
    }, onError: (_) => _scheduleReconnect());

    _subscription = channel.stream.listen(
      (message) {
        final data = jsonDecode(message as String) as Map<String, dynamic>;
        if (data['type'] != 'stats') return;
        _history.add(SystemStats.fromJson(data['data'] as Map<String, dynamic>));
        if (_history.length > historyLength) _history.removeAt(0);
        _controller.add(List.unmodifiable(_history));
      },
      onDone: () {
        // 4401 = the server rejected our session; reconnecting will not help.
        if (channel.closeCode == 4401) {
          _api.onUnauthorized?.call();
          return;
        }
        _scheduleReconnect();
      },
      onError: (_) => _scheduleReconnect(),
      cancelOnError: true,
    );
  }

  void _scheduleReconnect() {
    _subscription?.cancel();
    _subscription = null;
    _channel = null;
    if (_closed || (_retry?.isActive ?? false)) return;
    _retry = Timer(const Duration(seconds: 3), start);
  }

  void close() {
    _closed = true;
    _retry?.cancel();
    _subscription?.cancel();
    _channel?.sink.close();
    _controller.close();
  }
}
