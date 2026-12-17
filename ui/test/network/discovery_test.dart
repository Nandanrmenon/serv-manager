// Talks to the real network, so it only runs when asked for:
//   (cd backend && HORNBILL_HOST=0.0.0.0 HORNBILL_PORT=8181 npm run dev)
//   avahi-publish -s test _hornbillos._tcp 8181
//   flutter test test/network --run-skipped
// Sign-in uses the mock's demo account (alex).
@Tags(['network'])
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/connect/discovery.dart';
import 'package:hornbillos_ui/api/api_client.dart';
import 'package:hornbillos_ui/connect/servers.dart';
import 'package:hornbillos_ui/session.dart';
import 'package:hornbillos_ui/state/app_state.dart';

void main() {
  test('finds and checks the announced server', () async {
    final found = await discoverServers().toList();
    for (final s in found) {
      // ignore: avoid_print
      print('found ${s.name} at ${s.url}');
    }
    expect(found, isNotEmpty);
    for (final s in found) {
      expect(await checkServer(s.url), isNull);
    }
  }, timeout: const Timeout(Duration(seconds: 30)));

  test('each server keeps its own sign-in', () async {
    final url = Uri.parse('http://127.0.0.1:8181/');
    final key = serverTokenKey(url);

    final first = ServerSession(ApiClient(baseUri: url), tokenKey: key);
    await first.state.bootstrap();
    expect(first.state.stage, AppStage.signIn);
    await first.state.signIn('alex', 'alex-password-1');
    expect(first.state.stage, isIn([AppStage.ready, AppStage.wizard]));

    // The app opens again: straight in, no sign-in.
    final again = ServerSession(ApiClient(baseUri: url), tokenKey: key);
    await again.state.bootstrap();
    expect(again.state.user?.username, 'alex');

    // Another server address has no sign-in.
    final other = ServerSession(
      ApiClient(baseUri: Uri.parse('http://localhost:8181/')),
      tokenKey: serverTokenKey(Uri.parse('http://localhost:8181/')),
    );
    await other.state.bootstrap();
    expect(other.state.stage, AppStage.signIn);

    await again.state.signOut();
    for (final s in [first, again, other]) {
      s.dispose();
    }
  });
}
