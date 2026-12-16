import 'package:hornbill/hornbill.dart';
import 'package:material_symbols_icons/symbols.dart';
import 'package:material_ui/material_ui.dart';

/// Icons the catalog may name in an app's "icon" field.
const _icons = <String, IconData>{
  'movie': Symbols.movie_rounded,
  'photo_library': Symbols.photo_library_rounded,
  'sync': Symbols.sync_rounded,
  'home': Symbols.home_rounded,
  'monitoring': Symbols.monitoring_rounded,
  'headphones': Symbols.headphones_rounded,
  'library_music': Symbols.library_music_rounded,
  'terminal': Symbols.terminal_rounded,
  'hard_drive': Symbols.hard_drive_rounded,
};

/// The glyph for a catalog icon name.
IconData appIconData(String name) => _icons[name] ?? Symbols.apps_rounded;

/// An app's icon on a soft rounded tile.
class AppIcon extends StatelessWidget {
  const AppIcon({super.key, required this.icon, this.size = 44});

  final String icon;
  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = context.hColors;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: colors.primary.soft, borderRadius: BorderRadius.circular(size / 4)),
      child: Icon(appIconData(icon), size: size * 0.55, color: colors.primary.onSoft),
    );
  }
}
