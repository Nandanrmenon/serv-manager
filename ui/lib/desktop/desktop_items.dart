import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

import '../api/app_models.dart';
import '../screens/apps/app_icon.dart';

/// The colour family of a desktop icon, from the theme's roles.
enum IconTint { primary, secondary, tertiary, success, warning, danger, neutral }

/// Something the desktop can open in a window: one of HornbillOS's own tools,
/// or an installed app's web page.
class DesktopItem {
  const DesktopItem({
    required this.id,
    required this.title,
    required this.icon,
    required this.tint,
    this.description = '',
    this.size = const Size(960, 640),
    this.app,
  });

  /// Stable id, saved with the layout. Apps are `app:` followed by their catalog id.
  final String id;
  final String title;
  final String description;
  final IconData icon;
  final IconTint tint;

  /// The size a new window opens at.
  final Size size;

  /// Set for installed apps.
  final StoreApp? app;

  bool get isApp => app != null;

  static String appId(String catalogId) => 'app:$catalogId';
}

/// HornbillOS's own tools, in launcher order.
enum Tool {
  overview(
    'overview',
    'Server overview',
    'How the server is doing',
    Symbols.monitoring_rounded,
    IconTint.primary,
    adminOnly: true,
  ),
  storage('storage', 'Storage', 'Drives and space', Symbols.hard_drive_rounded, IconTint.tertiary, adminOnly: true),
  folders('folders', 'Folders', 'Shared and personal folders', Symbols.folder_rounded, IconTint.warning),
  sharing(
    'sharing',
    'Sharing',
    'Open folders from other computers',
    Symbols.folder_shared_rounded,
    IconTint.success,
    adminOnly: true,
  ),
  appStore(
    'app-store',
    'App Store',
    'Install and manage apps',
    Symbols.storefront_rounded,
    IconTint.danger,
    adminOnly: true,
  ),
  users('users', 'Users', 'People who use this server', Symbols.group_rounded, IconTint.secondary, adminOnly: true),
  settings(
    'settings',
    'Settings',
    'Server name, time zone and your account',
    Symbols.settings_rounded,
    IconTint.neutral,
  );

  const Tool(this.id, this.title, this.description, this.icon, this.tint, {this.adminOnly = false});

  final String id;
  final String title;
  final String description;
  final IconData icon;
  final IconTint tint;

  /// Members (not administrators) do not see it.
  final bool adminOnly;

  static Tool? byId(String id) {
    for (final t in values) {
      if (t.id == id) return t;
    }
    return null;
  }

  DesktopItem get item => DesktopItem(
    id: id,
    title: title,
    description: description,
    icon: icon,
    tint: tint,
    size: switch (this) {
      Tool.overview => const Size(900, 680),
      Tool.settings => const Size(760, 640),
      _ => const Size(1000, 680),
    },
  );
}

/// Everything [isAdmin] may open: the tools, then installed apps that have a web page.
List<DesktopItem> desktopItems({required bool isAdmin, List<StoreApp> apps = const []}) => [
  for (final tool in Tool.values)
    if (isAdmin || !tool.adminOnly) tool.item,
  for (final app in apps)
    if (app.installed != null && app.webScheme != null)
      DesktopItem(
        id: DesktopItem.appId(app.id),
        title: app.name,
        description: app.summary,
        icon: appIconData(app.icon),
        tint: IconTint.primary,
        size: const Size(1120, 720),
        app: app,
      ),
];

/// The colours for a tint, in this theme.
({Color base, Color onBase}) tintColors(BuildContext context, IconTint tint) {
  final c = context.hColors;
  final role = switch (tint) {
    IconTint.primary => c.primary,
    IconTint.secondary => c.secondary,
    IconTint.tertiary => c.tertiary,
    IconTint.success => c.success,
    IconTint.warning => c.warning,
    IconTint.danger => c.danger,
    IconTint.neutral => null,
  };
  if (role == null) return (base: c.neutral[600]!, onBase: c.neutral[50]!);
  return (base: role.base, onBase: role.onBase);
}

/// A desktop item's icon: a rounded tile in its tint with a soft sheen.
class ItemIcon extends StatelessWidget {
  const ItemIcon({super.key, required this.item, this.size = 48});

  final DesktopItem item;
  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = tintColors(context, item.tint);
    final top = Color.lerp(colors.base, Colors.white, 0.18)!;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * 0.26),
        gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [top, colors.base]),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: size * 0.12,
            offset: Offset(0, size * 0.04),
          ),
        ],
      ),
      child: Icon(item.icon, size: size * 0.54, color: colors.onBase, fill: 1),
    );
  }
}

/// The tool an alert points at (the server names them storage, apps, dashboard, settings).
Tool toolForAlert(String tool) => switch (tool) {
  'storage' => Tool.storage,
  'apps' => Tool.appStore,
  'dashboard' => Tool.overview,
  _ => Tool.settings,
};
