import 'dart:async';
import 'dart:io';

import 'package:multicast_dns/multicast_dns.dart';

import 'servers.dart';

/// Servers announce themselves under this name (see packaging/avahi).
const _service = '_hornbillos._tcp.local';

/// Looks for HornbillOS servers on the local network for [duration], and
/// reports each one that answers as a HornbillOS server.
Stream<SavedServer> discoverServers({Duration duration = const Duration(seconds: 4)}) async* {
  final client = MDnsClient(rawDatagramSocketFactory: _bind);
  try {
    await client.start();
  } on Object {
    return; // No network, or multicast is blocked: the address field still works.
  }

  final seen = <Uri>{};
  final checks = StreamController<SavedServer>();
  var pending = 0;
  var searching = true;
  void finishIfDone() {
    if (!searching && pending == 0) checks.close();
  }

  Future<void> resolve(String instance) async {
    try {
      await for (final srv in client.lookup<SrvResourceRecord>(ResourceRecordQuery.service(instance))) {
        await for (final ip in client.lookup<IPAddressResourceRecord>(ResourceRecordQuery.addressIPv4(srv.target))) {
          final url = Uri(scheme: 'http', host: ip.address.address, port: srv.port == 80 ? null : srv.port, path: '/');
          if (!seen.add(url)) continue;
          if (await checkServer(url) == null) checks.add(SavedServer(name: _label(instance), url: url));
        }
      }
    } on Object {
      // One server answering badly should not stop the search.
    } finally {
      pending--;
      finishIfDone();
    }
  }

  () async {
    try {
      await for (final ptr in client.lookup<PtrResourceRecord>(
        ResourceRecordQuery.serverPointer(_service),
        timeout: duration,
      )) {
        pending++;
        unawaited(resolve(ptr.domainName));
      }
    } on Object {
      // Treat as nothing found.
    }
    searching = false;
    finishIfDone();
  }();

  try {
    yield* checks.stream;
  } finally {
    client.stop();
  }
}

/// "hornbill._hornbillos._tcp.local" → "hornbill".
String _label(String instance) {
  final end = instance.indexOf('._hornbillos.');
  return (end > 0 ? instance.substring(0, end) : instance).replaceAll(r'\ ', ' ');
}

/// Shares port 5353 with the system's own mDNS service (avahi, Bonjour).
/// Windows has no SO_REUSEPORT, and Dart refuses the flag there.
Future<RawDatagramSocket> _bind(
  dynamic host,
  int port, {
  bool reuseAddress = true,
  bool reusePort = false,
  int ttl = 1,
}) => RawDatagramSocket.bind(host, port, reuseAddress: true, reusePort: !Platform.isWindows, ttl: ttl);
