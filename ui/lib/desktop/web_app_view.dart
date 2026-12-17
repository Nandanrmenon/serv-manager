import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../platform/platform.dart';

export 'web_app_frame_io.dart' if (dart.library.js_interop) 'web_app_frame_web.dart';

/// Title bar buttons for an app window: reload, and open in a browser tab.
List<Widget> webAppActions(BuildContext context, Uri url, VoidCallback reload) => [
  HButton(
    icon: Symbols.refresh_rounded,
    tooltip: 'Reload',
    onPressed: reload,
    size: HButtonSize.sm,
    variant: HButtonVariant.flat,
    color: HButtonColor.defaultColor,
  ),
  HButton(
    icon: Symbols.open_in_new_rounded,
    tooltip: 'Open in a browser tab',
    onPressed: () => openInBrowser(url),
    size: HButtonSize.sm,
    variant: HButtonVariant.flat,
    color: HButtonColor.defaultColor,
  ),
];
