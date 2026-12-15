import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/storage_models.dart';

enum DeviceKind {
  windows('Windows', Symbols.desktop_windows_rounded),
  mac('Mac', Symbols.laptop_mac_rounded),
  iphone('iPhone / iPad', Symbols.phone_iphone_rounded),
  android('Android', Symbols.phone_android_rounded);

  const DeviceKind(this.label, this.icon);

  final String label;
  final IconData icon;

  /// The kind of device this page is open on, as a sensible first choice.
  static DeviceKind get current => switch (defaultTargetPlatform) {
    TargetPlatform.macOS => mac,
    TargetPlatform.iOS => iphone,
    TargetPlatform.android => android,
    _ => windows,
  };
}

/// Step-by-step: open the server's folders from Windows, a Mac, or a phone.
/// With [share], the address goes straight to that folder.
class ConnectHelp extends StatefulWidget {
  const ConnectHelp({super.key, required this.info, this.share});

  final ConnectInfo info;
  final String? share;

  @override
  State<ConnectHelp> createState() => _ConnectHelpState();
}

class _ConnectHelpState extends State<ConnectHelp> {
  DeviceKind _device = DeviceKind.current;

  String get _host => widget.info.hostname;
  String? get _ip => widget.info.addresses.firstOrNull;

  String _windows(String host) => widget.share == null ? '\\\\$host' : '\\\\$host\\${widget.share}';
  String _smb(String host) =>
      widget.share == null ? 'smb://$host' : 'smb://$host/${Uri.encodeComponent(widget.share!)}';

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    final text = Theme.of(context).textTheme;

    final (address, steps, fallback) = switch (_device) {
      // Windows finds the server by its mDNS name; the plain name needs NetBIOS, which is off.
      DeviceKind.windows => (
        _windows('$_host.local'),
        [
          'Open File Explorer.',
          'Click the address bar at the top, type the address below, and press Enter.',
          'Sign in with your HornbillOS username and password. Tick "Remember my credentials".',
        ],
        _ip == null ? null : _windows(_ip!),
      ),
      DeviceKind.mac => (
        _smb('$_host.local'),
        [
          'In Finder, choose Go › Connect to Server (⌘K).',
          'Type the address below and click Connect.',
          'Choose "Registered User" and sign in with your HornbillOS username and password.',
        ],
        _ip == null ? null : _smb(_ip!),
      ),
      DeviceKind.iphone => (
        _smb('$_host.local'),
        [
          'Open the Files app and tap Browse.',
          'Tap ⋯ (top right), then Connect to Server.',
          'Type the address below, then sign in as a Registered User.',
        ],
        _ip == null ? null : _smb(_ip!),
      ),
      DeviceKind.android => (
        _ip == null ? _smb('$_host.local') : _smb(_ip!),
        [
          'Use a file manager app that can open network folders (SMB), for example "Cx File Explorer".',
          'Add a network location and type the address below.',
          'Sign in with your HornbillOS username and password.',
        ],
        null,
      ),
    };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final device in DeviceKind.values)
              HChip(
                label: device.label,
                iconData: device.icon,
                selected: _device == device,
                type: _device == device ? ChipType.primaryContainer : ChipType.secondaryContainer,
                onPressed: () => setState(() => _device = device),
              ),
          ],
        ),
        for (final (i, step) in steps.indexed)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 10,
            children: [
              SizedBox(
                width: 20,
                child: Text('${i + 1}.', style: text.bodyMedium?.copyWith(color: colors.mutedForeground)),
              ),
              Expanded(child: Text(step, style: text.bodyMedium)),
            ],
          ),
        _CopyField(value: address),
        if (fallback != null)
          Text.rich(
            TextSpan(
              children: [
                const TextSpan(text: 'If that does not work, use the address instead: '),
                TextSpan(text: fallback, style: const TextStyle(fontWeight: FontWeight.w600)),
              ],
            ),
            style: text.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
      ],
    );
  }
}

/// An address in a box with a copy button.
class _CopyField extends StatelessWidget {
  const _CopyField({required this.value});

  final String value;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return Container(
      padding: const EdgeInsets.only(left: 14, right: 6, top: 6, bottom: 6),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          Expanded(
            child: SelectableText(
              value,
              style: Theme.of(context).textTheme.bodyLarge?.copyWith(fontFamily: 'monospace'),
            ),
          ),
          HButton(
            icon: Symbols.content_copy_rounded,
            tooltip: 'Copy',
            variant: HButtonVariant.light,
            color: HButtonColor.defaultColor,
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: value));
              if (context.mounted) HToast.show(context, title: 'Copied', type: HToastType.success);
            },
          ),
        ],
      ),
    );
  }
}
