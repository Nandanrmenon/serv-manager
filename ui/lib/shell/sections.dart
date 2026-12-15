import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

/// The main areas of the panel, in sidebar order.
enum Section {
  dashboard('Dashboard', Symbols.space_dashboard_rounded),
  storage('Storage', Symbols.hard_drive_rounded),
  folders('Folders', Symbols.folder_rounded),
  shares('Sharing', Symbols.folder_shared_rounded),
  apps('Apps', Symbols.apps_rounded),
  users('Users', Symbols.group_rounded),
  settings('Settings', Symbols.settings_rounded);

  const Section(this.label, this.icon);

  final String label;
  final IconData icon;
}
