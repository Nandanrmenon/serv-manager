import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../platform/platform.dart';

/// A slim note above the page layout in browsers that do not get the desktop
/// (Firefox and others): where to get it. Closing it is remembered.
class BrowserNotice extends StatefulWidget {
  const BrowserNotice({super.key, required this.child});

  final Widget child;

  @override
  State<BrowserNotice> createState() => _BrowserNoticeState();
}

class _BrowserNoticeState extends State<BrowserNotice> {
  static const _key = 'hornbillos.browserNoticeClosed';

  bool _closed = storageGet(_key) != null;

  void _close() {
    storageSet(_key, '1');
    setState(() => _closed = true);
  }

  @override
  Widget build(BuildContext context) {
    if (_closed) return widget.child;
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Material(
          color: colors.backgroundMuted,
          child: Container(
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: colors.border))),
            padding: const EdgeInsets.fromLTRB(16, 6, 6, 6),
            child: Row(
              spacing: 12,
              children: [
                Icon(Symbols.desktop_windows_rounded, size: 20, color: colors.mutedForeground),
                Expanded(
                  child: Text(
                    'This browser gets the simple layout. For the HornbillOS desktop, use Chrome or Edge, '
                    'or the HornbillOS app for Windows, Mac and Linux.',
                    style: text.bodyMedium,
                  ),
                ),
                HButton(
                  icon: Symbols.close_rounded,
                  tooltip: 'Close',
                  onPressed: _close,
                  size: HButtonSize.sm,
                  variant: HButtonVariant.flat,
                  color: HButtonColor.defaultColor,
                ),
              ],
            ),
          ),
        ),
        Expanded(child: widget.child),
      ],
    );
  }
}
