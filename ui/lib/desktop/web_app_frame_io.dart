import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../platform/platform.dart';

/// The desktop app has no browser to show an app's page in a window, so it
/// opens apps in the system browser instead. This is only a safety net.
class WebAppView extends StatelessWidget {
  const WebAppView({super.key, required this.url, required this.title, required this.active});

  final Uri url;
  final String title;
  final bool active;

  @override
  Widget build(BuildContext context) => Center(
    child: HButton(
      label: Text('Open $title in your browser'),
      icon: Symbols.open_in_new_rounded,
      onPressed: () => openInBrowser(url),
    ),
  );
}
