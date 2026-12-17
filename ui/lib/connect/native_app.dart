import 'package:material_ui/material_ui.dart';

import '../api/api_client.dart';
import '../app.dart';
import '../session.dart';
import '../state/appearance.dart';
import 'connect_screen.dart';
import 'servers.dart';

/// The desktop app: opens the last server used, or asks which one to open.
class NativeApp extends StatefulWidget {
  const NativeApp({super.key});

  @override
  State<NativeApp> createState() => _NativeAppState();
}

class _NativeAppState extends State<NativeApp> {
  SavedServer? _server;
  ServerSession? _session;

  @override
  void initState() {
    super.initState();
    final last = loadServers().firstOrNull;
    if (last != null) _open(last);
  }

  @override
  void dispose() {
    _session?.dispose();
    super.dispose();
  }

  void _open(SavedServer server) {
    rememberServer(server);
    final session = ServerSession(
      ApiClient(baseUri: server.url),
      tokenKey: serverTokenKey(server.url),
      onSwitchServer: _close,
    );
    _show(server, session);
    session.state.bootstrap();
  }

  void _close() => _show(null, null);

  void _show(SavedServer? server, ServerSession? session) {
    final old = _session;
    setState(() {
      _server = server;
      _session = session;
    });
    // The screens still listen to the old session until the next frame.
    if (old != null) WidgetsBinding.instance.addPostFrameCallback((_) => old.dispose());
  }

  @override
  Widget build(BuildContext context) {
    final session = _session;
    if (session != null) {
      return HornbillOSApp(key: ValueKey(_server!.url), state: session.state, appearance: session.appearance);
    }
    final theme = const AppearanceSettings().hTheme;
    return MaterialApp(
      title: 'HornbillOS',
      debugShowCheckedModeBanner: false,
      theme: theme.lightTheme(),
      darkTheme: theme.darkTheme(),
      home: ConnectScreen(onConnect: _open),
    );
  }
}
