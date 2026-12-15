import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

/// The main areas of the panel, in sidebar order.
enum Section {
  dashboard('Dashboard', Symbols.space_dashboard_rounded),
  storage('Storage', Symbols.hard_drive_rounded),
  folders('Folders', Symbols.folder_rounded, forMembers: true),
  shares('Sharing', Symbols.folder_shared_rounded),
  apps('Apps', Symbols.apps_rounded),
  users('Users', Symbols.group_rounded),
  settings('Settings', Symbols.settings_rounded, forMembers: true);

  const Section(this.label, this.icon, {this.forMembers = false});

  final String label;
  final IconData icon;

  /// Members (non-administrators) see only these sections.
  final bool forMembers;

  static List<Section> visibleTo({required bool isAdmin}) =>
      isAdmin ? values : values.where((s) => s.forMembers).toList();
}
