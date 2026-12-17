import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../../widgets/brand.dart';

class LoadingScreen extends StatelessWidget {
  const LoadingScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: context.hColors.backgroundSubtle,
      body: const Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          spacing: 24,
          children: [BrandMark(size: 56), HSpinner()],
        ),
      ),
    );
  }
}

class UnreachableScreen extends StatelessWidget {
  const UnreachableScreen({super.key, required this.onRetry, this.onSwitchServer});

  final Future<void> Function() onRetry;

  /// Desktop app only: back to the list of servers.
  final VoidCallback? onSwitchServer;

  @override
  Widget build(BuildContext context) {
    return AuthLayout(
      title: 'Cannot reach your server',
      subtitle: 'Check that the server is switched on and connected to your network.',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          HButton(
            icon: Symbols.refresh_rounded,
            label: const Text('Try again'),
            fullWidth: true,
            onPressed: onRetry,
          ),
          if (onSwitchServer != null)
            HButton(
              label: const Text('Connect to a different server'),
              variant: HButtonVariant.light,
              color: HButtonColor.defaultColor,
              fullWidth: true,
              onPressed: onSwitchServer,
            ),
        ],
      ),
    );
  }
}
