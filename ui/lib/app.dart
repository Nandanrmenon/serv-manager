import 'package:material_ui/material_ui.dart';

import 'screens/auth/setup_screen.dart';
import 'screens/auth/sign_in_screen.dart';
import 'screens/auth/status_screens.dart';
import 'screens/setup/setup_wizard.dart';
import 'desktop/desktop_shell.dart';
import 'platform/platform.dart';
import 'widgets/browser_notice.dart';
import 'shell/app_shell.dart';
import 'state/app_state.dart';
import 'state/appearance.dart';

class HornbillOSApp extends StatelessWidget {
  const HornbillOSApp({super.key, required this.state, required this.appearance});

  final AppState state;

  /// Light or dark, accent colour and hornbill's style: chosen in Settings.
  final Appearance appearance;

  @override
  Widget build(BuildContext context) {
    return AppearanceScope(
      appearance: appearance,
      child: ListenableBuilder(listenable: appearance, builder: (context, _) => _app(appearance.value)),
    );
  }

  Widget _app(AppearanceSettings look) {
    final theme = look.hTheme;
    return MaterialApp(
      title: 'HornbillOS',
      debugShowCheckedModeBanner: false,
      theme: theme.lightTheme(),
      darkTheme: theme.darkTheme(),
      themeMode: look.theme,
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) => AnimatedSwitcher(
          duration: const Duration(milliseconds: 250),
          child: switch (state.stage) {
            AppStage.loading => const LoadingScreen(key: ValueKey('loading')),
            AppStage.unreachable => UnreachableScreen(
              key: const ValueKey('unreachable'),
              onRetry: state.bootstrap,
              onSwitchServer: state.onSwitchServer,
            ),
            AppStage.setup => SetupScreen(key: const ValueKey('setup'), state: state),
            AppStage.wizard => SetupWizard(key: const ValueKey('wizard'), state: state),
            AppStage.signIn => SignInScreen(key: const ValueKey('sign-in'), state: state),
            AppStage.ready => _SignedIn(key: const ValueKey('shell'), state: state),
          },
        ),
      ),
    );
  }
}

/// The desktop on screens big enough for windows; the page layout on phones and
/// narrow windows, and in browsers that draw the desktop too slowly (Firefox).
class _SignedIn extends StatelessWidget {
  const _SignedIn({super.key, required this.state});

  final AppState state;

  static const _minDesktop = Size(900, 560);

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final roomy = size.width >= _minDesktop.width && size.height >= _minDesktop.height;
    if (roomy && desktopLayoutSupported) return DesktopShell(key: const ValueKey('desktop'), state: state);
    final pages = AppShell(key: const ValueKey('pages'), state: state);
    return roomy ? BrowserNotice(child: pages) : pages;
  }
}
