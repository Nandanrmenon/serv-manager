import 'package:hornbill/hornbill.dart';
import 'package:material_ui/material_ui.dart';

import 'screens/auth/setup_screen.dart';
import 'screens/auth/sign_in_screen.dart';
import 'screens/auth/status_screens.dart';
import 'screens/setup/setup_wizard.dart';
import 'shell/app_shell.dart';
import 'state/app_state.dart';

/// Brand colour for HornbillOS: the orange of a hornbill's casque.
const brandScheme = HColourScheme.orange;

class HornbillOSApp extends StatelessWidget {
  const HornbillOSApp({super.key, required this.state});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    const theme = HTheme(
      colourScheme: brandScheme,
      // Bordered fields stay visible on cards in both light and dark mode.
      textFieldThemeData: HTextFieldThemeData(variant: HTextFieldVariant.bordered),
      buttonThemeData: HButtonThemeData(color: HButtonColor.primary),
    );
    return MaterialApp(
      title: 'HornbillOS',
      debugShowCheckedModeBanner: false,
      theme: theme.lightTheme(),
      darkTheme: theme.darkTheme(),
      themeMode: ThemeMode.system,
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) => AnimatedSwitcher(
          duration: const Duration(milliseconds: 250),
          child: switch (state.stage) {
            AppStage.loading => const LoadingScreen(key: ValueKey('loading')),
            AppStage.unreachable => UnreachableScreen(
              key: const ValueKey('unreachable'),
              onRetry: state.bootstrap,
            ),
            AppStage.setup => SetupScreen(key: const ValueKey('setup'), state: state),
            AppStage.wizard => SetupWizard(key: const ValueKey('wizard'), state: state),
            AppStage.signIn => SignInScreen(key: const ValueKey('sign-in'), state: state),
            AppStage.ready => AppShell(key: const ValueKey('shell'), state: state),
          },
        ),
      ),
    );
  }
}
