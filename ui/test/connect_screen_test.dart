import 'package:flutter_test/flutter_test.dart';
import 'package:hornbillos_ui/connect/connect_screen.dart';
import 'package:hornbillos_ui/connect/servers.dart';
import 'package:hornbillos_ui/state/appearance.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  testWidgets('shows servers found on the network and the address field', (tester) async {
    await tester.binding.setSurfaceSize(const Size(1280, 800));
    final theme = const AppearanceSettings().hTheme;
    await tester.pumpWidget(
      MaterialApp(
        theme: theme.lightTheme(),
        home: ConnectScreen(
          onConnect: (_) {},
          discover: () => Stream.value(SavedServer(name: 'hornbill', url: Uri.parse('http://192.168.1.20/'))),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Connect to HornbillOS'), findsOneWidget);
    expect(find.text('hornbill'), findsOneWidget);
    expect(find.text('192.168.1.20'), findsOneWidget);
    expect(find.text('Connect'), findsOneWidget);
  });

  testWidgets('says so when nothing answers', (tester) async {
    final theme = const AppearanceSettings().hTheme;
    await tester.pumpWidget(
      MaterialApp(
        theme: theme.lightTheme(),
        home: ConnectScreen(onConnect: (_) {}, discover: () => const Stream.empty()),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('No servers found. Type the address below instead.'), findsOneWidget);
    await tester.tap(find.text('Connect'));
    await tester.pump();
    expect(find.textContaining('Enter the server’s name or address'), findsOneWidget);
  });
}
